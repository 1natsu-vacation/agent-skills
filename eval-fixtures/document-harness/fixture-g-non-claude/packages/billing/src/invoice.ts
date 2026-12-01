import { createHash } from "node:crypto";

export interface InvoicePayload {
  customerId: string;
  amountYen: number;
  currency: "JPY";
}

interface StoredRecord {
  fingerprint: string;
  invoiceId: string;
  expiresAt: number;
}

const TTL_HOURS = Number(process.env.IDEMPOTENCY_KEY_TTL_HOURS ?? 24);
const seenKeys = new Map<string, StoredRecord>();

function buildFingerprint(payload: InvoicePayload): string {
  return createHash("sha256")
    .update(JSON.stringify([payload.customerId, payload.amountYen, payload.currency]))
    .digest("hex");
}

export function createInvoice(
  idempotencyKey: string,
  payload: InvoicePayload,
): { status: 200 | 201 | 409; invoiceId?: string; error?: string } {
  const now = Date.now();
  const existing = seenKeys.get(idempotencyKey);
  const fingerprint = buildFingerprint(payload);

  if (existing && existing.expiresAt > now) {
    if (existing.fingerprint !== fingerprint) {
      return { status: 409, error: "idempotency_key_conflict" };
    }
    return { status: 200, invoiceId: existing.invoiceId };
  }

  const invoiceId = `inv_${now}`;
  seenKeys.set(idempotencyKey, {
    fingerprint,
    invoiceId,
    expiresAt: now + TTL_HOURS * 60 * 60 * 1000,
  });
  return { status: 201, invoiceId };
}

export function handleCreateInvoiceRequest(
  headers: Record<string, string | undefined>,
  body: InvoicePayload,
): { status: 200 | 201 | 400 | 409; invoiceId?: string; error?: string } {
  const idempotencyKey =
    headers["X-Idempotency-Key"] ?? headers["x-idempotency-key"];
  if (!idempotencyKey) {
    return { status: 400, error: "missing_idempotency_key" };
  }
  return createInvoice(idempotencyKey, body);
}
