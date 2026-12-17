import { expect, it } from "vitest";
import { deliveryCityFor } from "../deliveryCity";

const deliveryCitySuggestion = { city: "Kolkata", pincode: "700070" };

it("uses the customer's city before a PIN suggestion", () => {
  expect(deliveryCityFor({ address: { city: " Bansdroni ", pincode: "700070" }, deliveryCitySuggestion }))
    .toBe("Bansdroni");
});

it("only suggests a city for the original PIN on an older address", () => {
  expect(deliveryCityFor({ address: { pincode: "700070" }, deliveryCitySuggestion })).toBe("Kolkata");
  expect(deliveryCityFor({ address: { pincode: "560007" }, deliveryCitySuggestion })).toBe("");
  expect(deliveryCityFor({})).toBe("");
});
