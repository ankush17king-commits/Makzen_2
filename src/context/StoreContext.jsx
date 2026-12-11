import { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react";
import { products as defaultProducts } from "../data/products";
import {
  DEFAULT_ADMIN_PIN_HASH,
  LEGACY_AUTH_KEY,
  createPinRecord,
} from "../utils/adminAuth";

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

  const updateProduct = useCallback((id, changes) => {
    setProductOverrides((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || {}), ...changes },
    }));
    showToast("Product updated successfully!");
  }, [showToast]);

  const deleteProduct = useCallback((id) => {
    setProductOverrides((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || {}), deleted: true },
    }));
    showToast("Product deleted successfully!");
  }, [showToast]);

  const toggleProductStock = useCallback((id) => {
    setProductOverrides((prev) => {
      const current = prev[id]?.inStock !== undefined ? prev[id].inStock : true;
      return {
        ...prev,
        [id]: { ...(prev[id] || {}), inStock: !current },
      };
    });
  }, []);

  const resetProductOverrides = useCallback(() => {
    setProductOverrides({});
    showToast("Product catalogue reset to defaults");
  }, [showToast]);

  // Orders Management
  const addOrder = useCallback((orderData) => {
    setOrders((prev) => [
      {
        id: orderData.orderId || `MKZ-${Math.floor(100000 + Math.random() * 900000)}`,
        status: "Pending Payment",
        createdAt: new Date().toISOString(),
        ...orderData,
      },
      ...prev,
    ]);
  }, []);

  const updateOrderStatus = useCallback((orderId, status) => {
    setOrders((prev) =>
      prev.map((o) => (o.orderId === orderId || o.id === orderId ? { ...o, status } : o))
    );
    showToast(`Order status updated to: ${status}`);
  }, [showToast]);

  const deleteOrder = useCallback((orderId) => {
    setOrders((prev) => prev.filter((o) => o.orderId !== orderId && o.id !== orderId));
    showToast("Order removed from list");
  }, [showToast]);

  const clearAllOrders = useCallback(() => {
    setOrders([]);
    showToast("Order history cleared");
  }, [showToast]);

  const updateSettings = useCallback((newSettings) => {
    setSettings((prev) => ({ ...prev, ...newSettings }));
    showToast("Settings saved!");
  }, [showToast]);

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
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used within StoreProvider");
  return ctx;
}

