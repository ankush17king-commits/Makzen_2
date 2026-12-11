import { createContext, useContext, useEffect, useMemo, useState, useCallback, useRef } from "react";
import { products as defaultProducts } from "../data/products";
import {
  DEFAULT_ADMIN_PIN_HASH,
  LEGACY_AUTH_KEY,
  createPinRecord,
} from "../utils/adminAuth";
import { verifyTotpCode } from "../utils/totp";

async function safeFetchJson(url, options = {}) {
  const res = await fetch(url, { credentials: "same-origin", ...options });
  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    return { res, data: null };
  }
  const data = await res.json().catch(() => null);
  return { res, data };
}

const StoreContext = createContext(null);

const CART_KEY = "makzen_cart_v1";
const WISHLIST_KEY = "makzen_wishlist_v1";
const PRODUCTS_OVERRIDE_KEY = "makzen_products_override_v1";
const ORDERS_LOG_KEY = "makzen_orders_log_v1";
const SETTINGS_KEY = "makzen_settings_v1";

const DEFAULT_SETTINGS = {
  adminPinHash: DEFAULT_ADMIN_PIN_HASH,
  phone: "+91 70009 09219",
  waNumber: "917000909219",
  freeShippingThreshold: 500,
  shippingFee: 49,
};

function readStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function readSettingsStorage() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    const { adminPin: _legacyPin, ...rest } = parsed;
    if (rest.freeShippingThreshold === 599 || !rest.freeShippingThreshold) {
      rest.freeShippingThreshold = 500;
    }
    return { ...DEFAULT_SETTINGS, ...rest };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function StoreProvider({ children }) {
  const [productOverrides, setProductOverrides] = useState(() => readStorage(PRODUCTS_OVERRIDE_KEY, {}));
  const [orders, setOrders] = useState(() => readStorage(ORDERS_LOG_KEY, []));
  const [settings, setSettings] = useState(() => readSettingsStorage());
  const [cart, setCart] = useState(() => readStorage(CART_KEY, []));
  const [wishlist, setWishlist] = useState(() => readStorage(WISHLIST_KEY, []));
  const [isCartOpen, setCartOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [cloudSyncStatus, setCloudSyncStatus] = useState("checking"); // "checking" | "connected" | "local"
  const [adminAuthInvalidatedAt, setAdminAuthInvalidatedAt] = useState(0);
  const [serverTotpEnabled, setServerTotpEnabled] = useState(false);
  const lastSyncRef = useRef(0);

  // Sync to localStorage
  useEffect(() => {
    localStorage.setItem(PRODUCTS_OVERRIDE_KEY, JSON.stringify(productOverrides));
  }, [productOverrides]);

  // Migrate any legacy plaintext adminPin / auth boolean out of localStorage
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        localStorage.removeItem(LEGACY_AUTH_KEY);
        const raw = localStorage.getItem(SETTINGS_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed.adminPin) {
          const hashed = parsed.adminPinHash || (await createPinRecord(String(parsed.adminPin)));
          if (!cancelled) {
            setSettings((prev) => {
              const { adminPin: _drop, ...clean } = prev;
              return { ...clean, adminPinHash: hashed };
            });
          }
        }
      } catch {
        // Ignore migration errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    localStorage.setItem(ORDERS_LOG_KEY, JSON.stringify(orders));
  }, [orders]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    localStorage.setItem(CART_KEY, JSON.stringify(cart));
  }, [cart]);

  useEffect(() => {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(wishlist));
  }, [wishlist]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  const showToast = useCallback((message) => setToast({ message, id: Date.now() }), []);

  const refreshStore = useCallback(async () => {
    try {
      const { res, data } = await safeFetchJson("/api/store");
      if (res.ok && data?.configured === true) {
        setCloudSyncStatus("connected");
        setProductOverrides(data.productOverrides && typeof data.productOverrides === "object" ? data.productOverrides : {});
        if (data.settings && typeof data.settings === "object") {
          setSettings((prev) => ({ ...prev, ...data.settings }));
        }
        return true;
      }
      setCloudSyncStatus("local");
      return false;
    } catch {
      setCloudSyncStatus("local");
      return false;
    }
  }, []);

  // Load live store overrides & public settings on mount and tab focus
  useEffect(() => {
    lastSyncRef.current = Date.now();
    refreshStore();

    const syncIfStale = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastSyncRef.current > 5000) {
        lastSyncRef.current = now;
        refreshStore();
      }
    };

    window.addEventListener("focus", syncIfStale);
    document.addEventListener("visibilitychange", syncIfStale);
    return () => {
      window.removeEventListener("focus", syncIfStale);
      document.removeEventListener("visibilitychange", syncIfStale);
    };
  }, [refreshStore]);

  const applyServerAdminData = useCallback((data) => {
    if (!data || data.configured !== true) return;
    setCloudSyncStatus("connected");
    if (typeof data.totpEnabled === "boolean") {
      setServerTotpEnabled(data.totpEnabled);
    }
    if (data.productOverrides && typeof data.productOverrides === "object") {
      setProductOverrides(data.productOverrides);
    }
    if (data.settings && typeof data.settings === "object") {
      setSettings((prev) => ({ ...prev, ...data.settings }));
    }
    if (Array.isArray(data.orders)) {
      setOrders(data.orders);
    }
  }, []);

  const postAdminMutation = useCallback(
    async (payload) => {
      if (cloudSyncStatus !== "connected") return { ok: true, local: true };
      try {
        const { res, data } = await safeFetchJson("/api/admin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.status === 401) {
          setAdminAuthInvalidatedAt(Date.now());
          showToast(data?.error || "Admin session expired. Please log in again.");
          refreshStore();
          return { ok: false, unauthorized: true, error: data?.error };
        }
        if (!res.ok || !data?.ok) {
          const errMsg = data?.error || "Failed to sync change to cloud.";
          showToast(errMsg);
          return {
            ok: false,
            error: errMsg,
            totpSetupRequired: Boolean(data?.totpSetupRequired),
          };
        }
        if (typeof data.totpEnabled === "boolean") {
          setServerTotpEnabled(data.totpEnabled);
        }
        if (data.productOverrides) setProductOverrides(data.productOverrides);
        if (data.settings) setSettings((prev) => ({ ...prev, ...data.settings }));
        if (Array.isArray(data.orders)) setOrders(data.orders);
        return { ok: true, data };
      } catch {
        showToast("Network error while syncing changes.");
        refreshStore();
        return { ok: false, error: "Network error while syncing changes." };
      }
    },
    [cloudSyncStatus, refreshStore, showToast]
  );

  // Compute merged products with overrides (inStock, price, mrp, etc.)
  const products = useMemo(() => {
    return defaultProducts
      .filter((p) => !(productOverrides[p.id]?.deleted))
      .map((p) => {
        const override = productOverrides[p.id] || {};
        return {
          ...p,
          ...override,
          inStock: override.inStock !== undefined ? override.inStock : true,
        };
      });
  }, [productOverrides]);

  const getProduct = useCallback((id) => products.find((p) => p.id === id), [products]);

  const totpEnabled = cloudSyncStatus === "connected" ? serverTotpEnabled : Boolean(settings?.totpSecret);

  const updateProduct = useCallback(
    async (id, changes, otp = "") => {
      const touchesPrice = changes.price !== undefined || changes.mrp !== undefined;

      if (cloudSyncStatus === "connected") {
        const result = await postAdminMutation({
          action: "updateProduct",
          productId: id,
          changes,
          otp,
        });
        if (result.ok) {
          showToast("Product updated across mobile & web!");
        }
        return result;
      }

      if (touchesPrice) {
        if (!settings?.totpSecret) {
          const error = "Set up Authenticator OTP first before changing prices.";
          showToast(error);
          return { ok: false, error, totpSetupRequired: true };
        }
        const validOtp = await verifyTotpCode(settings.totpSecret, otp);
        if (!validOtp) {
          const error = "Invalid 6-digit Authenticator OTP. Please try again.";
          showToast(error);
          return { ok: false, error };
        }
      }

      setProductOverrides((prev) => ({
        ...prev,
        [id]: { ...(prev[id] || {}), ...changes },
      }));
      showToast("Product updated successfully!");
      return { ok: true };
    },
    [cloudSyncStatus, postAdminMutation, settings?.totpSecret, showToast]
  );

  const deleteProduct = useCallback(
    async (id) => {
      setProductOverrides((prev) => ({
        ...prev,
        [id]: { ...(prev[id] || {}), deleted: true },
      }));
      const result = await postAdminMutation({ action: "deleteProduct", productId: id });
      if (result.ok) {
        showToast("Product deleted successfully!");
      }
    },
    [postAdminMutation, showToast]
  );

  const toggleProductStock = useCallback(
    async (id) => {
      setProductOverrides((prev) => {
        const current = prev[id]?.inStock !== undefined ? prev[id].inStock : true;
        return {
          ...prev,
          [id]: { ...(prev[id] || {}), inStock: !current },
        };
      });
      await postAdminMutation({ action: "toggleProductStock", productId: id });
    },
    [postAdminMutation]
  );

  const resetProductOverrides = useCallback(
    async (otp = "") => {
      if (cloudSyncStatus === "connected") {
        const result = await postAdminMutation({ action: "resetProductOverrides", otp });
        if (result.ok) {
          showToast("Product catalogue reset to defaults");
        }
        return result;
      }

      if (!settings?.totpSecret) {
        const error = "Set up Authenticator OTP first before resetting prices.";
        showToast(error);
        return { ok: false, error, totpSetupRequired: true };
      }
      const validOtp = await verifyTotpCode(settings.totpSecret, otp);
      if (!validOtp) {
        const error = "Invalid 6-digit Authenticator OTP. Please try again.";
        showToast(error);
        return { ok: false, error };
      }

      setProductOverrides({});
      showToast("Product catalogue reset to defaults");
      return { ok: true };
    },
    [cloudSyncStatus, postAdminMutation, settings?.totpSecret, showToast]
  );

  // Orders Management
  const addOrder = useCallback(
    async (orderData, { isManual = false } = {}) => {
      const enriched = {
        id: orderData.orderId || `MKZ-${Math.floor(100000 + Math.random() * 900000)}`,
        status: "Pending Payment",
        createdAt: new Date().toISOString(),
        ...orderData,
      };
      setOrders((prev) => [enriched, ...prev]);

      if (cloudSyncStatus === "connected") {
        if (isManual) {
          await postAdminMutation({ action: "addOrder", order: enriched });
        } else {
          try {
            await safeFetchJson("/api/orders", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ order: enriched }),
            });
          } catch {
            // Keep local order even if network fails
          }
        }
      }
    },
    [cloudSyncStatus, postAdminMutation]
  );

  const updateOrderStatus = useCallback(
    async (orderId, status) => {
      setOrders((prev) =>
        prev.map((o) => (o.orderId === orderId || o.id === orderId ? { ...o, status } : o))
      );
      const result = await postAdminMutation({ action: "updateOrderStatus", orderId, status });
      if (result.ok) {
        showToast(`Order status updated to: ${status}`);
      }
    },
    [postAdminMutation, showToast]
  );

  const deleteOrder = useCallback(
    async (orderId) => {
      setOrders((prev) => prev.filter((o) => o.orderId !== orderId && o.id !== orderId));
      const result = await postAdminMutation({ action: "deleteOrder", orderId });
      if (result.ok) {
        showToast("Order removed from list");
      }
    },
    [postAdminMutation, showToast]
  );

  const clearAllOrders = useCallback(async () => {
    setOrders([]);
    const result = await postAdminMutation({ action: "clearAllOrders" });
    if (result.ok) {
      showToast("Order history cleared");
    }
  }, [postAdminMutation, showToast]);

  const updateSettings = useCallback(
    async (newSettings) => {
      setSettings((prev) => ({ ...prev, ...newSettings }));
      const { adminPinHash: _skipPin, totpSecret: _skipTotp, ...publicChanges } = newSettings;
      if (Object.keys(publicChanges).length > 0 && cloudSyncStatus === "connected") {
        const result = await postAdminMutation({ action: "updateSettings", settings: publicChanges });
        if (result.ok) {
          showToast("Settings saved across mobile & web!");
        }
        return;
      }
      showToast("Settings saved!");
    },
    [cloudSyncStatus, postAdminMutation, showToast]
  );

  // Cart & Wishlist actions
  const addToCart = useCallback(
    (productId, qty = 1) => {
      const product = products.find((p) => p.id === productId);
      if (product && product.inStock === false) {
        showToast("Sorry, this item is currently out of stock!");
        return;
      }
      setCart((prev) => {
        const existing = prev.find((i) => i.id === productId);
        if (existing) {
          return prev.map((i) => (i.id === productId ? { ...i, qty: i.qty + qty } : i));
        }
        return [...prev, { id: productId, qty }];
      });
      showToast(`${product ? product.name : "Item"} added to cart`);
      setCartOpen(true);
    },
    [products, showToast]
  );

  const removeFromCart = useCallback((productId) => {
    setCart((prev) => prev.filter((i) => i.id !== productId));
  }, []);

  const updateQty = useCallback((productId, qty) => {
    setCart((prev) =>
      qty <= 0
        ? prev.filter((i) => i.id !== productId)
        : prev.map((i) => (i.id === productId ? { ...i, qty } : i))
    );
  }, []);

  const clearCart = useCallback(() => {
    setCart([]);
  }, []);

  const toggleWishlist = useCallback(
    (productId) => {
      setWishlist((prev) => {
        const has = prev.includes(productId);
        const product = products.find((p) => p.id === productId);
        showToast(has ? `${product?.name || "Item"} removed from wishlist` : `${product?.name || "Item"} added to wishlist`);
        return has ? prev.filter((id) => id !== productId) : [...prev, productId];
      });
    },
    [products, showToast]
  );

  const cartWithDetails = useMemo(
    () =>
      cart
        .map((item) => ({ ...item, product: products.find((p) => p.id === item.id) }))
        .filter((i) => i.product),
    [cart, products]
  );

  const subtotal = useMemo(
    () => cartWithDetails.reduce((sum, i) => sum + (i.product.price || 0) * i.qty, 0),
    [cartWithDetails]
  );

  const itemCount = useMemo(() => cart.reduce((sum, i) => sum + i.qty, 0), [cart]);

  const freeShippingThreshold = settings?.freeShippingThreshold || 500;
  const shippingFee = subtotal >= freeShippingThreshold || subtotal === 0 ? 0 : (settings?.shippingFee || 49);
  const finalTotal = subtotal + shippingFee;

  const value = {
    products,
    getProduct,
    updateProduct,
    deleteProduct,
    toggleProductStock,
    resetProductOverrides,
    orders,
    addOrder,
    updateOrderStatus,
    deleteOrder,
    clearAllOrders,
    settings,
    updateSettings,
    cart: cartWithDetails,
    addToCart,
    removeFromCart,
    updateQty,
    clearCart,
    subtotal,
    itemCount,
    isCartOpen,
    setCartOpen,
    wishlist,
    toggleWishlist,
    freeShippingThreshold,
    shippingFee,
    finalTotal,
    toast,
    showToast,
    cloudSyncStatus,
    refreshStore,
    applyServerAdminData,
    adminAuthInvalidatedAt,
    totpEnabled,
    setServerTotpEnabled,
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used within StoreProvider");
  return ctx;
}

