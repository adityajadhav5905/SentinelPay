import { analyticsClient } from './client';

const ANALYTICS_URL = import.meta.env.VITE_API_URL_ANALYTICS || 'http://localhost:3003';

/** Admin analysis API (analytics-service). Every call needs a staff login. */
export const analyticsApi = {
    listTransactions: async (params) => (await analyticsClient.get('/transactions', { params })).data,
    getTransaction: async (id) => (await analyticsClient.get(`/transactions/${id}`)).data,
    labelTransaction: async (id, label, note) =>
        (await analyticsClient.patch(`/transactions/${id}/label`, { label, note })).data,
    /** Record the customer's YES / NO reply to a "Was this you?" alert. */
    recordCustomerReply: async (id, reply) =>
        (await analyticsClient.post(`/transactions/${id}/customer-reply`, { reply })).data,
    /** Ask the investigation agent to look at a payment again. */
    requestInvestigation: async (id) => (await analyticsClient.post(`/transactions/${id}/investigate`)).data,

    listCustomers: async (params) => (await analyticsClient.get('/customers', { params })).data,
    getCustomer: async (id) => (await analyticsClient.get(`/customers/${id}`)).data,

    overview: async (range) => (await analyticsClient.get('/stats/overview', { params: { range } })).data,
    timeseries: async (range) => (await analyticsClient.get('/stats/timeseries', { params: { range } })).data,
    breakdown: async (range) => (await analyticsClient.get('/stats/breakdown', { params: { range } })).data,

    evaluation: async (range) => (await analyticsClient.get('/evaluation', { params: { range } })).data,

    /** URL for the live SSE stream (EventSource cannot send headers, so the token goes in the query). */
    eventsUrl: (token) => `${ANALYTICS_URL}/events?token=${encodeURIComponent(token)}`,
};
