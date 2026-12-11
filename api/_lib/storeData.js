export const STORE_KEY = "makzen:store:v1";
export const ORDERS_KEY = "makzen:orders:v1";

export const DEFAULT_PUBLIC_SETTINGS = {
  phone: "+91 70009 09219",
  waNumber: "917000909219",
  freeShippingThreshold: 500,
  shippingFee: 49,
};

export function sanitizePublicSettings(input = {}) {
  const out = {};
  if (typeof input.phone === "string" && input.phone.trim()) {
    out.phone = input.phone.trim().slice(0, 32);
  }
  if (typeof input.waNumber === "string" && input.waNumber.trim()) {
    out.waNumber = input.waNumber.replace(/[^0-9]/g, "").slice(0, 20);
  }
  if (input.freeShippingThreshold !== undefined) {
    const val = Number(input.freeShippingThreshold);
    if (Number.isFinite(val) && val >= 0) out.freeShippingThreshold = val;
  }
  if (input.shippingFee !== undefined) {
    const val = Number(input.shippingFee);
    if (Number.isFinite(val) && val >= 0) out.shippingFee = val;
  }
  return out;
}

export function sanitizeProductOverride(changes = {}) {
  const out = {};
  if (changes.price !== undefined) {
    const p = Number(changes.price);
    if (Number.isFinite(p) && p > 0) out.price = p;
  }
  if (changes.mrp !== undefined) {
    const m = Number(changes.mrp);
    if (Number.isFinite(m) && m > 0) out.mrp = m;
  }
  if (typeof changes.inStock === "boolean") {
    out.inStock = changes.inStock;
  }
  if (typeof changes.deleted === "boolean") {
    out.deleted = changes.deleted;
  }
  return out;
}
