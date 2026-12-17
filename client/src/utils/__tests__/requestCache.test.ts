import { beforeEach, describe, expect, it, vi } from "vitest";
import api from "../../services/api/api";
import { cachedGet, invalidateRequestCache } from "../../services/api/requestCache";

vi.mock("../../services/api/api", () => ({
  default: {
    get: vi.fn(),
  },
}));

describe("requestCache", () => {
  beforeEach(() => {
    invalidateRequestCache();
    vi.clearAllMocks();
  });

  it("coalesces concurrent identical GET requests into one network call", async () => {
    let resolveRequest!: (value: { data: { ok: boolean } }) => void;
    const pending = new Promise<{ data: { ok: boolean } }>((resolve) => {
      resolveRequest = resolve;
    });
    vi.mocked(api.get).mockReturnValueOnce(pending as any);

    const p1 = cachedGet("categories:all", "/categories");
    const p2 = cachedGet("categories:all", "/categories");

    expect(api.get).toHaveBeenCalledTimes(1);
    resolveRequest({ data: { ok: true } });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ ok: true });
    expect(r2).toEqual({ ok: true });
  });

  it("does not cache across sequential calls when ttlMs is omitted or 0", async () => {
    vi.mocked(api.get)
      .mockResolvedValueOnce({ data: { count: 1 } } as any)
      .mockResolvedValueOnce({ data: { count: 2 } } as any);

    const first = await cachedGet("live:orders", "/orders");
    const second = await cachedGet("live:orders", "/orders");

    expect(api.get).toHaveBeenCalledTimes(2);
    expect(first).toEqual({ count: 1 });
    expect(second).toEqual({ count: 2 });
  });

  it("caches within ttlMs and invalidates by prefix", async () => {
    vi.mocked(api.get)
      .mockResolvedValueOnce({ data: ["cat1"] } as any)
      .mockResolvedValueOnce({ data: ["plan1"] } as any)
      .mockResolvedValueOnce({ data: ["cat2"] } as any);

    const c1 = await cachedGet("categories:list", "/categories", { ttlMs: 30_000 });
    const c2 = await cachedGet("categories:list", "/categories", { ttlMs: 30_000 });
    const p1 = await cachedGet("membership:plans", "/membership/plans", { ttlMs: 30_000 });

    expect(c1).toEqual(["cat1"]);
    expect(c2).toEqual(["cat1"]);
    expect(p1).toEqual(["plan1"]);
    expect(api.get).toHaveBeenCalledTimes(2);

    invalidateRequestCache("categories:");

    const p2 = await cachedGet("membership:plans", "/membership/plans", { ttlMs: 30_000 });
    const c3 = await cachedGet("categories:list", "/categories", { ttlMs: 30_000 });

    expect(p2).toEqual(["plan1"]);
    expect(c3).toEqual(["cat2"]);
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it("isolates per-caller AbortSignal from shared in-flight request", async () => {
    let resolveRequest!: (value: { data: string[] }) => void;
    const pending = new Promise<{ data: string[] }>((resolve) => {
      resolveRequest = resolve;
    });
    vi.mocked(api.get).mockReturnValueOnce(pending as any);

    const c1 = new AbortController();
    const c2 = new AbortController();

    const p1 = cachedGet("categories:abort-test", "/categories", {
      signal: c1.signal,
      config: { params: { active: true } },
    });
    const p2 = cachedGet("categories:abort-test", "/categories", {
      signal: c2.signal,
      config: { params: { active: true } },
    });

    expect(api.get).toHaveBeenCalledWith("/categories", { params: { active: true }, signal: undefined });

    c1.abort();
    await expect(p1).rejects.toMatchObject({ name: "AbortError" });

    resolveRequest({ data: ["done"] });
    await expect(p2).resolves.toEqual(["done"]);
  });

  it("rejects immediately when passed an already-aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      cachedGet("categories:pre-aborted", "/categories", { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(api.get).not.toHaveBeenCalled();
  });

  it("does not repopulate an invalidated cache from a previous in-flight request", async () => {
    let finishOld!: (value: { data: string }) => void;
    const oldResponse = new Promise<{ data: string }>((resolve) => { finishOld = resolve; });
    vi.mocked(api.get).mockReturnValueOnce(oldResponse as any).mockResolvedValueOnce({ data: "new" } as any);
    const old = cachedGet("catalog:race", "/catalog", { ttlMs: 30_000 });
    invalidateRequestCache("catalog:");
    await expect(cachedGet("catalog:race", "/catalog", { ttlMs: 30_000 })).resolves.toBe("new");
    finishOld({ data: "old" });
    await expect(old).resolves.toBe("old");
    await expect(cachedGet("catalog:race", "/catalog", { ttlMs: 30_000 })).resolves.toBe("new");
    expect(api.get).toHaveBeenCalledTimes(2);
  });
});
