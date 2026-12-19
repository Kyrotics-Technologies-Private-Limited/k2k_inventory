//src/services/api/orderApi.ts
import api from '../api/api';
import { parseShippingLabel } from '../../utils/shippingLabel';
import type { ShippingLabel } from '../../utils/shippingLabel';
// import { getAuth } from 'firebase/auth';
import type {
  Order,
  TrackingInfo,
  CreateOrderPayload,
  CreateOfflineOrderPayload,
  CreateOfflineOrderResponse,
  RecordOfflinePaymentPayload,
  RecordOfflinePaymentResponse,
  UpdateOrderStatusPayload,
  AssistedCatalogResponse,
  CustomerAddressesResponse,
  CustomerAddress,
  AssistedQuoteItemInput,
  AssistedQuoteResponse,
  AssistedSpecialDiscount,
  CreateAssistedOrderPayload,
  AssistedOrderSummary,
} from '../../types/order';



// const getAuthToken = async () => {
//   const auth = getAuth();
//   const user = auth.currentUser;
//   if (!user) throw new Error('User not authenticated');
//   return await user.getIdToken();
// };

import { canDownloadInvoice } from '../../utils/assistedOrder';
export { canDownloadInvoice };

async function fetchInvoicePdf(orderId: string): Promise<Blob> {
  const response = await api.get(`/orders/${orderId}/invoice?download=true`, { responseType: "blob" });
  if (response.data.type !== "application/pdf") throw new Error("Expected an invoice PDF");
  return response.data;
}

export const orderApi = {
  generateShippingLabel: async (orderId: string, expectedAwb: string, signal?: AbortSignal): Promise<ShippingLabel> => {
    // The AWB is used only for response matching, never sent to the backend.
    // Avoid automatically falling back to a remote environment for this POST.
    const config = { timeout: 45000, signal, skipRemoteFallback: true };
    const { data } = await api.post<unknown>(`/orders/${encodeURIComponent(orderId)}/shipping-label`, {}, config);
    return parseShippingLabel(data, orderId, expectedAwb);
  },
  refreshTracking: async (orderId: string): Promise<TrackingInfo> => {
    const { data } = await api.post<TrackingInfo>(
      `/orders/${encodeURIComponent(orderId)}/track/refresh`, {}, { timeout: 20000 }
    );
    if (data?.order_id !== orderId) throw new Error("Unexpected tracking response");
    return data;
  },

  createOrder: async (payload: CreateOrderPayload): Promise<Order> => {
    //const token = await getAuthToken();
    const response = await api.post(`/orders/create`, payload, {
      //headers: { Authorization: `Bearer ${token}` }
    });
    return response.data;
  },

  createOfflineOrder: async (payload: CreateOfflineOrderPayload): Promise<CreateOfflineOrderResponse> => {
    const response = await api.post(`/orders/admin/offline`, payload);
    return response.data;
  },

  recordOfflinePayment: async (
    orderId: string,
    payload: RecordOfflinePaymentPayload,
  ): Promise<RecordOfflinePaymentResponse> => {
    const response = await api.post(`/orders/admin/offline/${encodeURIComponent(orderId)}/payments`, payload);
    return response.data;
  },

  getAssistedCatalog: async (): Promise<AssistedCatalogResponse> => {
    const response = await api.get(`/orders/admin/assisted/catalog`, { skipRemoteFallback: true } as any);
    return response.data;
  },

  checkAssistedServiceability: async (
    pincode: string,
  ): Promise<{ pincode: string; serviceable: boolean; services: string[] }> => {
    const response = await api.get(`/orders/admin/assisted/serviceability`, {
      params: { pincode },
      skipRemoteFallback: true,
    } as any);
    return response.data;
  },

  quoteAssistedOrder: async (payload: {
    customerId: string;
    addressId?: string | null;
    address?: Omit<CustomerAddress, "id">;
    items: AssistedQuoteItemInput[];
    specialDiscount?: AssistedSpecialDiscount;
  }): Promise<AssistedQuoteResponse> => {
    const response = await api.post(`/orders/admin/assisted/quote`, payload, { skipRemoteFallback: true } as any);
    return response.data;
  },

  createAssistedOrder: async (payload: CreateAssistedOrderPayload): Promise<AssistedOrderSummary> => {
    const response = await api.post(`/orders/admin/assisted`, payload, {
      timeout: 30000,
      skipRemoteFallback: true,
    } as any);
    return response.data;
  },

  getAssistedOrderById: async (orderId: string): Promise<AssistedOrderSummary> => {
    const response = await api.get(`/orders/admin/assisted/${encodeURIComponent(orderId)}`, {
      skipRemoteFallback: true,
    } as any);
    return response.data;
  },

  retryAssistedPaymentLink: async (
    orderId: string,
    options?: { regenerateIfTerminal?: boolean; expiresInSeconds?: number },
  ): Promise<AssistedOrderSummary> => {
    const response = await api.post(
      `/orders/admin/assisted/${encodeURIComponent(orderId)}/payment-link`,
      options || {},
      { timeout: 30000, skipRemoteFallback: true } as any
    );
    return response.data;
  },

  sendAssistedPaymentLinkSms: async (
    orderId: string,
  ): Promise<{ sent: boolean; orderId: string; providerLinkId: string; phone?: string | null; order?: AssistedOrderSummary }> => {
    const response = await api.post(
      `/orders/admin/assisted/${encodeURIComponent(orderId)}/notify-sms`,
      {},
      { skipRemoteFallback: true } as any
    );
    return response.data;
  },

  checkAssistedPaymentStatus: async (
    orderId: string,
  ): Promise<{ syncResult: { synced: boolean; status: string; code?: string | null; linkState?: string; paymentId?: string | null }; order: AssistedOrderSummary }> => {
    const response = await api.post(
      `/orders/admin/assisted/${encodeURIComponent(orderId)}/check-payment`,
      {},
      { timeout: 30000, skipRemoteFallback: true } as any
    );
    return response.data;
  },

  getAssistedCustomerAddresses: async (customerId: string): Promise<CustomerAddressesResponse> => {
    const response = await api.get(`/admin/customers/${encodeURIComponent(customerId)}/addresses`, {
      skipRemoteFallback: true,
    } as any);
    return response.data;
  },

  createAssistedCustomerAddress: async (
    customerId: string,
    payload: Omit<CustomerAddress, "id">,
  ): Promise<CustomerAddress> => {
    const response = await api.post(`/admin/customers/${encodeURIComponent(customerId)}/addresses`, payload, {
      skipRemoteFallback: true,
    } as any);
    return response.data;
  },

  // getOrders: async (): Promise<Order[]> => {
  //   const token = await getAuthToken();
  //   const response = await api.get(`/orders`, {
  //     headers: { Authorization: `Bearer ${token}` }
  //   });
  //   return response.data;
  // },

  // getAllOrders: async (): Promise<Order[]> => {
  //   const token = await getAuthToken();
  //   const response = await api.get(`/orders/getAllOrders`, {
  //     headers: { Authorization: `Bearer ${token}` }
  //   });
  //   return response.data;
  // },
  // ✅ Get All Orders (admin only)
  getAllOrdersForAdmin: async (): Promise<Order[]> => {
    //const token = await getAuthToken();
    const response = await api.get(`/orders`);
    return response.data;
  },

  getOrderById: async (orderId: string): Promise<Order> => {
    //const token = await getAuthToken();
    const response = await api.get(`/orders/${orderId}`);
    return response.data;
  },

  cancelOrder: async (orderId: string): Promise<void> => {
    //const token = await getAuthToken();
    await api.put(`/orders/${orderId}/cancel`, {});
  },

  // getTracking: async (orderId: string): Promise<TrackingInfo> => {
  //   //const token = await getAuthToken();
  //   const response = await api.get(`/orders/${orderId}/tracking`, {
  //     //headers: { Authorization: `Bearer ${token}` }
  //   });
  //   return response.data;
  // },

  downloadInvoiceFile: async (orderId: string, orderNumber?: string): Promise<void> => {
    const url = URL.createObjectURL(await fetchInvoicePdf(orderId));
    const link = document.createElement("a");
    link.href = url;
    link.download = `Invoice-${orderNumber || orderId}.pdf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  printInvoice: async (orderId: string): Promise<void> => {
    const url = URL.createObjectURL(await fetchInvoicePdf(orderId));
    const frame = document.createElement("iframe");
    frame.title = "Invoice print preview";
    frame.style.cssText = "position:fixed;left:-9999px;width:1px;height:1px;border:0";
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        window.clearTimeout(timer);
        frame.remove();
        URL.revokeObjectURL(url);
      };
      const fail = () => {
        cleanup();
        reject(new Error("Unable to open invoice for printing"));
      };
      let timer = window.setTimeout(fail, 30000);
      frame.onerror = fail;
      frame.onload = () => {
        const viewer = frame.contentWindow;
        if (!viewer) return fail();
        window.clearTimeout(timer);
        // Some browser PDF viewers do not dispatch afterprint.
        timer = window.setTimeout(cleanup, 120000);
        try {
          viewer.addEventListener("afterprint", cleanup, { once: true });
          viewer.focus();
          viewer.print();
          resolve();
        } catch {
          fail();
        }
      };
      frame.src = url;
      document.body.appendChild(frame);
    });
  },

  updateOrderStatus: async (
    orderId: string,
    payload: UpdateOrderStatusPayload
  ): Promise<{ awb?: string; existing?: boolean; estimated_delivery_date?: string | null; estimated_delivery_source?: string | null }> => {
    const response = await api.patch(`/orders/${orderId}/status`, payload);
    return response.data;
  },

};
