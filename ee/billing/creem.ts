// Creem, the merchant of record that bills hosted Straye: its REST API and webhook signatures.
// https://docs.creem.io/api-reference. Licensed under ee/LICENSE.

export type Interval = "month" | "year";
export type PaidPlan = "pro" | "agency";

export type CreemConfig = {
  apiKey: string;
  webhookSecret: string;
  /** test-api.creem.io for a test key (creem_test_...), api.creem.io for a live one. CREEM_API_URL overrides. */
  apiUrl: string;
  /** The product for each plan and billing interval: CREEM_PRODUCT_PRO_MONTHLY and the like. */
  products: Record<PaidPlan, Record<Interval, string | undefined>>;
};

const env = (name: string) => process.env[name]?.trim() || undefined;

/** This deployment's Creem settings, or null when billing is off (either the key or the webhook secret missing). */
export function creemConfig(): CreemConfig | null {
  const apiKey = env("CREEM_API_KEY");
  const webhookSecret = env("CREEM_WEBHOOK_SECRET");
  if (!apiKey || !webhookSecret) return null;
  return {
    apiKey,
    webhookSecret,
    apiUrl: (
      env("CREEM_API_URL") ?? (apiKey.startsWith("creem_test_") ? "https://test-api.creem.io" : "https://api.creem.io")
    ).replace(/\/+$/, ""),
    products: {
      pro: { month: env("CREEM_PRODUCT_PRO_MONTHLY"), year: env("CREEM_PRODUCT_PRO_YEARLY") },
      agency: { month: env("CREEM_PRODUCT_AGENCY_MONTHLY"), year: env("CREEM_PRODUCT_AGENCY_YEARLY") },
    },
  };
}

/** Which plan and interval a Creem product is, or null for a product that isn't one of Straye's. */
export function productPlan(config: CreemConfig, productId: string): { plan: PaidPlan; interval: Interval } | null {
  for (const plan of ["pro", "agency"] as const)
    for (const interval of ["month", "year"] as const)
      if (config.products[plan][interval] === productId) return { plan, interval };
  return null;
}

export class CreemError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(config: CreemConfig, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${config.apiUrl}${path}`, {
    method,
    headers: { "x-api-key": config.apiKey, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  if (!response.ok)
    throw new CreemError(`Creem ${method} ${path} answered ${response.status}: ${text.slice(0, 300)}`, response.status);
  return (text ? JSON.parse(text) : {}) as T;
}

/** A hosted checkout for `units` editor seats of a product; the webhook carries `metadata` back. */
export function createCheckout(
  config: CreemConfig,
  args: {
    productId: string;
    units: number;
    email: string;
    successUrl: string;
    requestId: string;
    metadata: Record<string, string>;
  },
): Promise<{ id: string; checkout_url: string }> {
  return call(config, "POST", "/v1/checkouts", {
    product_id: args.productId,
    units: args.units,
    request_id: args.requestId,
    success_url: args.successUrl,
    customer: { email: args.email },
    metadata: args.metadata,
  });
}

/** A one-time link to Creem's customer portal: cards, invoices, cancelling. */
export async function customerPortal(config: CreemConfig, customerId: string): Promise<string> {
  const answer = await call<{ customer_portal_link: string }>(config, "POST", "/v1/customers/billing", {
    customer_id: customerId,
  });
  return answer.customer_portal_link;
}

type SubscriptionItem = { id: string; product_id: string; price_id?: string; units?: number };

/** Changes how many seats a subscription pays for, prorated now. The webhook that follows records it. */
export async function setSubscriptionSeats(config: CreemConfig, subscriptionId: string, units: number): Promise<void> {
  const subscription = await call<{ items?: SubscriptionItem[] }>(
    config,
    "GET",
    `/v1/subscriptions?subscription_id=${encodeURIComponent(subscriptionId)}`,
  );
  const item = subscription.items?.[0];
  if (!item) throw new CreemError("That subscription has no seats to change.", 409);
  await call(config, "POST", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    items: [{ id: item.id, ...(item.price_id ? { price_id: item.price_id } : {}), units }],
    update_behavior: "proration-charge-immediately",
  });
}

const encoder = new TextEncoder();

/**
 * Whether `signature` (the creem-signature header) is the HMAC-SHA256 of the raw body with the webhook secret, as
 * hex. Compared in constant time. WebCrypto, so it runs in Convex's default runtime.
 */
export async function validSignature(rawBody: string, signature: string | null, secret: string): Promise<boolean> {
  if (!signature) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
  const expected = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const given = signature.trim().toLowerCase();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

/** One charge, refund or failed attempt on a customer's account, as the Billing tab lists it. */
export type Invoice = { id: string; at: number; description: string; amount: number; currency: string; status: string };

/** The customer's latest transactions, newest first (GET /v1/transactions/search). */
export async function listInvoices(config: CreemConfig, customerId: string, limit = 6): Promise<Invoice[]> {
  const answer = await call<{ items?: Record<string, unknown>[] }>(
    config,
    "GET",
    `/v1/transactions/search?customer_id=${encodeURIComponent(customerId)}&page_size=${limit}`,
  );
  return (answer.items ?? [])
    .map((item) => {
      const at = typeof item.created_at === "number" ? item.created_at : Date.parse(String(item.created_at ?? ""));
      return {
        id: String(item.id ?? ""),
        at: Number.isFinite(at) ? at : 0,
        description: typeof item.description === "string" && item.description ? item.description : "Subscription",
        // Cents, as Creem sends them.
        amount: Number(item.amount_paid ?? item.amount ?? 0),
        currency: String(item.currency ?? "USD"),
        status: String(item.status ?? "paid"),
      };
    })
    .filter((invoice) => invoice.id)
    .sort((a, b) => b.at - a.at);
}
