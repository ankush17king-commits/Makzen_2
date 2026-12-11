import { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import QRCode from "qrcode";
import {
  Lock,
  Package,
  ShoppingBag,
  AlertCircle,
  Trash2,
  Edit2,
  Plus,
  RefreshCw,
  ExternalLink,
  MessageSquare,
  Search,
  LogOut,
  X,
  Eye,
  EyeOff,
  ShieldCheck,
  ShieldAlert,
  Smartphone,
  Copy
} from "lucide-react";
import { useStore } from "../context/StoreContext";
import ProductImage from "../components/ProductImage";
import {
  DEFAULT_ADMIN_PIN_HASH,
  SESSION_IDLE_TIMEOUT_MS,
  verifyPin,
  createPinRecord,
  validateNewPasscode,
  getLockoutState,
  recordFailedAttempt,
  clearFailedAttempts,
  createAdminSession,
  validateAdminSession,
  touchAdminSession,
  clearAdminSession
} from "../utils/adminAuth";
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from "../utils/totp";

async function safeJsonFetch(url, options = {}) {
  const res = await fetch(url, { credentials: "same-origin", ...options });
  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    return { res, data: null };
  }
  const data = await res.json().catch(() => null);
  return { res, data };
}

export default function Admin() {
  const {
    products,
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
    showToast,
    cloudSyncStatus,
    applyServerAdminData,
    adminAuthInvalidatedAt,
    totpEnabled,
    setServerTotpEnabled
  } = useStore();

  const activePinHash = settings?.adminPinHash || DEFAULT_ADMIN_PIN_HASH;

  const [serverAuthMode, setServerAuthMode] = useState(false);
  const [serverIsDefaultPin, setServerIsDefaultPin] = useState(false);
  const isDefaultPin = serverAuthMode ? serverIsDefaultPin : activePinHash === DEFAULT_ADMIN_PIN_HASH;

  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);

  const [pinInput, setPinInput] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [pinError, setPinError] = useState(false);
  const [pinSubmitting, setPinSubmitting] = useState(false);
  const [lockout, setLockout] = useState(() => getLockoutState());
  const [activeTab, setActiveTab] = useState("dashboard");
  const lastTouchRef = useRef(0);
  const lastActivityMsRef = useRef(Date.now());

  // Product edit modal state
  const [editingProduct, setEditingProduct] = useState(null);
  const [editPrice, setEditPrice] = useState("");
  const [editMrp, setEditMrp] = useState("");
  const [editOtp, setEditOtp] = useState("");
  const [editPriceError, setEditPriceError] = useState("");
  const [savingPrice, setSavingPrice] = useState(false);

  // Reset catalogue OTP modal state
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetOtp, setResetOtp] = useState("");
  const [resetError, setResetError] = useState("");
  const [resettingCatalog, setResettingCatalog] = useState(false);

  // TOTP Authenticator setup & disable state
  const [setupSecret, setSetupSecret] = useState("");
  const [setupQrUrl, setSetupQrUrl] = useState("");
  const [setupOtpInput, setSetupOtpInput] = useState("");
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupError, setSetupError] = useState("");
  const [showDisableTotp, setShowDisableTotp] = useState(false);
  const [disablePasscode, setDisablePasscode] = useState("");
  const [disableOtp, setDisableOtp] = useState("");
  const [disableBusy, setDisableBusy] = useState(false);

  // Manual order modal state
  const [showManualOrderModal, setShowManualOrderModal] = useState(false);
  const [manualOrder, setManualOrder] = useState({
    name: "",
    phone: "",
    address: "",
    city: "Jaipur",
    state: "Rajasthan",
    pincode: "302001",
    productId: products[0]?.id || "",
    qty: 1,
    paymentMethod: "Cash on Delivery (COD)"
  });

  // Orders filter & search
  const [orderFilter, setOrderFilter] = useState("all");
  const [orderSearch, setOrderSearch] = useState("");

  // Settings PIN change state
  const [currentPinInput, setCurrentPinInput] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [savingPin, setSavingPin] = useState(false);
  const [newPhone, setNewPhone] = useState(settings?.phone || "+91 70009 09219");

  useEffect(() => {
    document.title = "Makzen Admin — Store Dashboard";
    let robotsMeta = document.querySelector('meta[name="robots"]');
    let created = false;
    const prevContent = robotsMeta?.getAttribute("content");
    if (!robotsMeta) {
      robotsMeta = document.createElement("meta");
      robotsMeta.setAttribute("name", "robots");
      document.head.appendChild(robotsMeta);
      created = true;
    }
    robotsMeta.setAttribute("content", "noindex, nofollow");
    return () => {
      if (created) {
        robotsMeta.remove();
      } else if (prevContent !== null && prevContent !== undefined) {
        robotsMeta.setAttribute("content", prevContent);
      }
    };
  }, []);

  useEffect(() => {
    if (settings?.phone) {
      setNewPhone(settings.phone);
    }
  }, [settings?.phone]);

  useEffect(() => {
    if (adminAuthInvalidatedAt > 0) {
      setIsAuthenticated(false);
    }
  }, [adminAuthInvalidatedAt]);

  // Check server admin session first, falling back to local session when Redis is not configured
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { res, data } = await safeJsonFetch("/api/admin");
        if (active && res.ok && data?.configured === true) {
          setServerAuthMode(true);
          if (data.authenticated) {
            applyServerAdminData(data);
            setServerIsDefaultPin(Boolean(data.isDefaultPin));
            lastActivityMsRef.current = Date.now();
            setIsAuthenticated(true);
          } else {
            setIsAuthenticated(false);
          }
          setCheckingSession(false);
          return;
        }
      } catch {
        // Fallback to local verification
      }

      const valid = await validateAdminSession(activePinHash);
      if (active) {
        setServerAuthMode(false);
        setIsAuthenticated(valid);
        setCheckingSession(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [activePinHash, applyServerAdminData]);

  // Countdown timer when temporarily locked out
  useEffect(() => {
    if (!lockout.locked) return;
    const timer = setInterval(() => {
      if (serverAuthMode) {
        setLockout((prev) => {
          const nextSec = Math.max(0, prev.remainingSeconds - 1);
          return nextSec > 0
            ? { ...prev, remainingSeconds: nextSec }
            : { locked: false, remainingSeconds: 0, attempts: prev.attempts };
        });
      } else {
        setLockout(getLockoutState());
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [lockout.locked, serverAuthMode]);

  // Auto-lock on inactivity or session expiry
  useEffect(() => {
    if (!isAuthenticated) return;
    lastActivityMsRef.current = Date.now();

    const handleActivity = () => {
      const now = Date.now();
      lastActivityMsRef.current = now;
      if (!serverAuthMode && now - lastTouchRef.current > 10000) {
        lastTouchRef.current = now;
        touchAdminSession();
      }
    };

    const events = ["mousemove", "keydown", "click", "touchstart"];
    events.forEach((evt) => window.addEventListener(evt, handleActivity, { passive: true }));

    const checker = setInterval(async () => {
      if (serverAuthMode) {
        if (Date.now() - lastActivityMsRef.current >= SESSION_IDLE_TIMEOUT_MS) {
          await safeJsonFetch("/api/admin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "logout" }),
          }).catch(() => {});
          setIsAuthenticated(false);
          showToast("Admin session locked due to inactivity.");
        }
        return;
      }

      const valid = await validateAdminSession(activePinHash);
      if (!valid) {
        setIsAuthenticated(false);
        showToast("Admin session locked due to inactivity.");
      }
    }, 30000);

    return () => {
      events.forEach((evt) => window.removeEventListener(evt, handleActivity));
      clearInterval(checker);
    };
  }, [isAuthenticated, serverAuthMode, activePinHash, showToast]);

  const handlePinSubmit = async (e) => {
    e?.preventDefault();
    if (lockout.locked || !pinInput || pinSubmitting) return;

    if (serverAuthMode) {
      setPinSubmitting(true);
      try {
        const { res, data } = await safeJsonFetch("/api/admin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "login", passcode: pinInput }),
        });

        if (res.ok && data?.ok) {
          applyServerAdminData(data);
          setServerIsDefaultPin(Boolean(data.isDefaultPin));
          setLockout({ locked: false, remainingSeconds: 0, attempts: 0 });
          lastActivityMsRef.current = Date.now();
          setIsAuthenticated(true);
          setPinError(false);
          setPinInput("");
          setShowPin(false);
          showToast("Welcome to Makzen Admin!");
        } else {
          if (data?.lockout) {
            setLockout(data.lockout);
          }
          setPinError(true);
          setPinInput("");
          showToast(data?.error || "Incorrect passcode. Please try again.");
        }
      } catch {
        showToast("Network error while signing in.");
      } finally {
        setPinSubmitting(false);
      }
      return;
    }

    const currentLock = getLockoutState();
    if (currentLock.locked) {
      setLockout(currentLock);
      return;
    }

    setPinSubmitting(true);
    try {
      const isValid = await verifyPin(pinInput, activePinHash);
      if (isValid) {
        clearFailedAttempts();
        setLockout(getLockoutState());
        await createAdminSession(activePinHash);
        setIsAuthenticated(true);
        setPinError(false);
        setPinInput("");
        setShowPin(false);
        showToast("Welcome to Makzen Admin!");
      } else {
        const nextLockout = recordFailedAttempt();
        setLockout(nextLockout);
        setPinError(true);
        setPinInput("");
        if (nextLockout.locked) {
          showToast(`Too many failed attempts. Locked for ${nextLockout.remainingSeconds}s.`);
        } else {
          showToast("Incorrect passcode. Please try again.");
        }
      }
    } finally {
      setPinSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (serverAuthMode) {
      await safeJsonFetch("/api/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      }).catch(() => {});
    }
    clearAdminSession();
    setIsAuthenticated(false);
    setPinInput("");
    setShowPin(false);
    showToast("Logged out of Admin Portal.");
  };

  const handleUpdatePasscode = async (e) => {
    e.preventDefault();
    if (savingPin) return;

    const validationError = validateNewPasscode(newPin);
    if (validationError) {
      showToast(validationError);
      return;
    }

    if (newPin.trim() !== confirmPin.trim()) {
      showToast("New passcodes do not match.");
      return;
    }

    setSavingPin(true);
    try {
      if (serverAuthMode) {
        const { res, data } = await safeJsonFetch("/api/admin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "changePasscode",
            currentPasscode: currentPinInput,
            newPasscode: newPin.trim(),
          }),
        });
        if (!res.ok || !data?.ok) {
          showToast(data?.error || "Failed to update passcode.");
          return;
        }
        setServerIsDefaultPin(false);
        setCurrentPinInput("");
        setNewPin("");
        setConfirmPin("");
        showToast("Admin passcode updated securely across all devices!");
        return;
      }

      const currentValid = await verifyPin(currentPinInput, activePinHash);
      if (!currentValid) {
        showToast("Current passcode is incorrect.");
        return;
      }

      const newHash = await createPinRecord(newPin.trim());
      updateSettings({ adminPinHash: newHash });
      await createAdminSession(newHash);
      setCurrentPinInput("");
      setNewPin("");
      setConfirmPin("");
      showToast("Admin passcode updated securely!");
    } finally {
      setSavingPin(false);
    }
  };

  const handleStartTotpSetup = async () => {
    setSetupBusy(true);
    setSetupError("");
    setSetupOtpInput("");
    try {
      let secret = "";
      let otpauthUri = "";
      if (serverAuthMode) {
        const { res, data } = await safeJsonFetch("/api/admin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "beginTotpSetup" }),
        });
        if (!res.ok || !data?.ok) {
          setSetupError(data?.error || "Failed to start OTP setup.");
          return;
        }
        secret = data.secret;
        otpauthUri = data.otpauthUri;
      } else {
        secret = generateTotpSecret();
        otpauthUri = buildOtpAuthUri(secret);
      }

      const qrUrl = await QRCode.toDataURL(otpauthUri, { width: 200, margin: 1 });
      setSetupSecret(secret);
      setSetupQrUrl(qrUrl);
    } catch {
      setSetupError("Could not generate QR code. Please try again.");
    } finally {
      setSetupBusy(false);
    }
  };

  const handleConfirmTotpSetup = async (e) => {
    e.preventDefault();
    if (setupBusy) return;
    const cleanOtp = setupOtpInput.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(cleanOtp)) {
      setSetupError("Enter the 6-digit code from your Authenticator app.");
      return;
    }
    setSetupBusy(true);
    setSetupError("");
    try {
      if (serverAuthMode) {
        const { res, data } = await safeJsonFetch("/api/admin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "confirmTotpSetup", otp: cleanOtp }),
        });
        if (!res.ok || !data?.ok) {
          setSetupError(data?.error || "Invalid 6-digit OTP code.");
          return;
        }
        setServerTotpEnabled(true);
      } else {
        const ok = await verifyTotpCode(setupSecret, cleanOtp);
        if (!ok) {
          setSetupError("Invalid 6-digit OTP code. Check your app and try again.");
          return;
        }
        updateSettings({ totpSecret: setupSecret });
      }
      setSetupSecret("");
      setSetupQrUrl("");
      setSetupOtpInput("");
      setEditPriceError("");
      setResetError("");
      showToast("Authenticator OTP enabled! Price changes now require OTP.");
    } finally {
      setSetupBusy(false);
    }
  };

  const handleDisableTotp = async (e) => {
    e.preventDefault();
    if (disableBusy) return;
    setDisableBusy(true);
    try {
      if (serverAuthMode) {
        const { res, data } = await safeJsonFetch("/api/admin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "disableTotp",
            passcode: disablePasscode,
            otp: disableOtp.replace(/\s+/g, ""),
          }),
        });
        if (!res.ok || !data?.ok) {
          showToast(data?.error || "Failed to disable Authenticator OTP.");
          return;
        }
        setServerTotpEnabled(false);
      } else {
        const passOk = await verifyPin(disablePasscode, activePinHash);
        if (!passOk) {
          showToast("Current admin passcode is incorrect.");
          return;
        }
        const otpOk = await verifyTotpCode(settings?.totpSecret, disableOtp);
        if (!otpOk) {
          showToast("Current 6-digit Authenticator OTP is incorrect.");
          return;
        }
        updateSettings({ totpSecret: "" });
      }
      setShowDisableTotp(false);
      setDisablePasscode("");
      setDisableOtp("");
      showToast("Authenticator OTP disabled.");
    } finally {
      setDisableBusy(false);
    }
  };

  const handleSaveProductEdit = async (e) => {
    e.preventDefault();
    if (!editingProduct || savingPrice) return;
    const priceNum = Number(editPrice);
    const mrpNum = Number(editMrp);
    if (isNaN(priceNum) || priceNum <= 0) {
      setEditPriceError("Please enter a valid selling price.");
      return;
    }
    const cleanOtp = editOtp.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(cleanOtp)) {
      setEditPriceError("Enter the 6-digit OTP from your Authenticator app.");
      return;
    }

    setSavingPrice(true);
    setEditPriceError("");
    try {
      const result = await updateProduct(
        editingProduct.id,
        {
          price: priceNum,
          mrp: isNaN(mrpNum) || mrpNum <= 0 ? priceNum : mrpNum,
        },
        cleanOtp
      );
      if (result?.ok) {
        setEditingProduct(null);
        setEditOtp("");
      } else {
        setEditPriceError(result?.error || "Could not update price.");
      }
    } finally {
      setSavingPrice(false);
    }
  };

  const handleConfirmResetCatalogue = async (e) => {
    e.preventDefault();
    if (resettingCatalog) return;
    const cleanOtp = resetOtp.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(cleanOtp)) {
      setResetError("Enter the 6-digit OTP from your Authenticator app.");
      return;
    }
    setResettingCatalog(true);
    setResetError("");
    try {
      const result = await resetProductOverrides(cleanOtp);
      if (result?.ok) {
        setShowResetModal(false);
        setResetOtp("");
      } else {
        setResetError(result?.error || "Could not reset catalogue.");
      }
    } finally {
      setResettingCatalog(false);
    }
  };

  const handleCreateManualOrder = (e) => {
    e.preventDefault();
    if (!manualOrder.name || !manualOrder.phone) {
      showToast("Please provide customer name and phone");
      return;
    }
    const selectedProd = products.find((p) => p.id === manualOrder.productId) || products[0];
    const itemSubtotal = (selectedProd?.price || 190) * manualOrder.qty;
    const threshold = settings?.freeShippingThreshold || 500;
    const itemShipping = itemSubtotal >= threshold ? 0 : (settings?.shippingFee || 49);
    const totalAmount = itemSubtotal + itemShipping;

    const orderId = `MKZ-${Math.floor(100000 + Math.random() * 900000)}`;
    const orderDate = new Date().toLocaleString("en-IN", {
      dateStyle: "medium",
      timeStyle: "short"
    });

    addOrder({
      orderId,
      date: orderDate,
      items: [{ product: selectedProd, qty: Number(manualOrder.qty) }],
      subtotal: itemSubtotal,
      shipping: itemShipping,
      total: totalAmount,
      customer: {
        name: manualOrder.name,
        phone: manualOrder.phone,
        address: manualOrder.address,
        city: manualOrder.city,
        state: manualOrder.state,
        pincode: manualOrder.pincode
      },
      paymentMethod: manualOrder.paymentMethod
    }, { isManual: true });

    setShowManualOrderModal(false);
    setManualOrder({
      name: "",
      phone: "",
      address: "",
      city: "Jaipur",
      state: "Rajasthan",
      pincode: "302001",
      productId: products[0]?.id || "",
      qty: 1,
      paymentMethod: "Cash on Delivery (COD)"
    });
    showToast("Manual order created successfully!");
  };

  // Metrics
  const totalRevenue = orders.reduce((sum, o) => sum + (o.total || 0), 0);
  const totalOrders = orders.length;
  const pendingOrders = orders.filter((o) => o.status === "Pending Payment" || o.status === "Confirmed").length;
  const outOfStockCount = products.filter((p) => p.inStock === false).length;

  const filteredOrders = orders.filter((o) => {
    const matchesFilter = orderFilter === "all" ? true : o.status === orderFilter;
    const matchesSearch =
      orderSearch === "" ||
      o.orderId?.toLowerCase().includes(orderSearch.toLowerCase()) ||
      o.customer?.name?.toLowerCase().includes(orderSearch.toLowerCase()) ||
      o.customer?.phone?.includes(orderSearch);
    return matchesFilter && matchesSearch;
  });

  // LOCK SCREEN
  if (checkingSession) {
    return (
      <div className="min-h-[80vh] flex items-center justify-center px-4 py-12">
        <div className="text-xs font-semibold text-charcoal/50">Verifying session...</div>
      </div>
    );
  }

  if (!isAuthenticated) {
    const remainingBeforeLock = Math.max(0, 5 - lockout.attempts);
    return (
      <div className="min-h-[80vh] flex items-center justify-center px-4 py-12">
        <div className="bg-cream border border-charcoal/15 rounded-3xl p-8 max-w-sm w-full shadow-lg text-center">
          <div className="w-16 h-16 bg-saffron/15 text-deep-orange rounded-2xl flex items-center justify-center mx-auto mb-4">
            <Lock size={32} />
          </div>

          <h1 className="font-display font-extrabold text-2xl text-charcoal mb-1">Admin Portal</h1>
          <p className="text-xs text-charcoal/60 mb-6">Enter your admin passcode to continue</p>

          <form onSubmit={handlePinSubmit} className="space-y-4">
            <div>
              <div className="relative">
                <input
                  type={showPin ? "text" : "password"}
                  maxLength={32}
                  autoFocus
                  autoComplete="current-password"
                  disabled={lockout.locked || pinSubmitting}
                  placeholder="Enter passcode"
                  value={pinInput}
                  onChange={(e) => {
                    setPinInput(e.target.value);
                    setPinError(false);
                  }}
                  className={`w-full text-center tracking-[4px] font-bold text-xl py-3.5 pl-4 pr-11 rounded-xl border bg-white outline-none disabled:opacity-50 ${
                    pinError || lockout.locked
                      ? "border-red-500 ring-2 ring-red-200"
                      : "border-charcoal/20 focus:border-forest"
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowPin((s) => !s)}
                  aria-label={showPin ? "Hide passcode" : "Show passcode"}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-charcoal/45 hover:text-charcoal p-1"
                >
                  {showPin ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
              {lockout.locked ? (
                <p className="text-xs font-semibold text-red-600 mt-2">
                  Too many failed attempts. Try again in {lockout.remainingSeconds}s.
                </p>
              ) : (
                pinError && (
                  <p className="text-xs font-semibold text-red-600 mt-2">
                    Incorrect passcode. {remainingBeforeLock} attempt{remainingBeforeLock === 1 ? "" : "s"} left before lockout.
                  </p>
                )
              )}
            </div>

            <button
              type="submit"
              disabled={lockout.locked || pinSubmitting || !pinInput}
              className="btn-primary w-full rounded-full py-3.5 text-sm font-bold shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {lockout.locked
                ? `LOCKED (${lockout.remainingSeconds}s)`
                : pinSubmitting
                ? "VERIFYING..."
                : "UNLOCK DASHBOARD"}
            </button>
          </form>

          <div className="mt-8 pt-4 border-t border-charcoal/10 flex flex-col gap-2">
            <p className="text-[11px] text-charcoal/45 flex items-center justify-center gap-1">
              <ShieldCheck size={12} /> Auto-locks after 15m of inactivity
            </p>
            <Link to="/" className="text-xs text-charcoal/50 hover:text-charcoal flex items-center justify-center gap-1">
              ← Return to Makzen Store
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // DASHBOARD
  return (
    <div className="max-w-7xl mx-auto px-4 md:px-6 py-8 md:py-12">
      {/* Header */}
      <div className="bg-charcoal text-cream rounded-2xl p-6 mb-8 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-md">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="bg-saffron text-charcoal text-xs font-black px-2.5 py-0.5 rounded-md uppercase">
              Admin
            </span>
            <h1 className="font-display font-extrabold text-2xl md:text-3xl text-cream">
              Makzen Store Dashboard
            </h1>
            <span
              className={`text-[11px] font-bold px-2.5 py-1 rounded-full ${
                cloudSyncStatus === "connected"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-amber-500/20 text-amber-200"
              }`}
            >
              {cloudSyncStatus === "connected" ? "● Cloud Sync Live (Mobile & Web)" : "● Local-Only Mode"}
            </span>
          </div>
          <p className="text-xs text-cream/70 mt-1">
            Store Contact: <span className="font-semibold text-saffron">{settings?.phone || "+91 70009 09219"}</span>
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Link
            to="/"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 bg-cream/10 hover:bg-cream/20 text-cream text-xs font-semibold px-4 py-2.5 rounded-full transition-colors"
          >
            View Live Store <ExternalLink size={13} />
          </Link>

          <button
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 bg-red-500/20 hover:bg-red-500/30 text-red-300 text-xs font-semibold px-4 py-2.5 rounded-full transition-colors"
          >
            <LogOut size={13} /> Logout
          </button>
        </div>
      </div>

      {/* Cloud Sync setup notice when Redis env vars are not attached yet */}
      {cloudSyncStatus === "local" && (
        <div className="mb-6 bg-beige/70 border border-charcoal/15 rounded-2xl px-5 py-4 text-xs text-charcoal/80 space-y-1">
          <p className="font-bold text-charcoal">
            Cross-Device Sync Not Connected Yet (Changes stay only in this browser)
          </p>
          <p>
            To sync admin changes live to mobile and all visitors for free: open your project in{" "}
            <span className="font-semibold">Vercel Dashboard → Storage → Create Database → Upstash Redis (Free)</span>,
            connect it to this project, and redeploy.
          </p>
        </div>
      )}

      {/* Default PIN warning banner */}
      {isDefaultPin && (
        <div className="mb-6 bg-amber-50 border border-amber-300 rounded-2xl px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-amber-900 text-xs font-semibold">
            <ShieldAlert size={18} className="text-amber-600 shrink-0" />
            <span>You are currently using the default passcode. Update it to a strong custom passcode right away.</span>
          </div>
          <button
            onClick={() => setActiveTab("settings")}
            className="text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 rounded-xl shrink-0 self-start sm:self-center transition-colors"
          >
            Change Passcode
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 mb-8 bg-beige/50 p-1.5 rounded-2xl border border-charcoal/10">
        {[
          { id: "dashboard", label: "📊 Overview", count: null },
          { id: "products", label: "📦 Products & Stock", count: outOfStockCount ? `${outOfStockCount} Out` : null, alert: outOfStockCount > 0 },
          { id: "orders", label: "📑 Orders & Customers", count: orders.length },
          { id: "settings", label: "⚙️ Store Settings", count: null },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex items-center gap-2 px-5 py-3 rounded-xl font-bold text-sm transition-all ${
              activeTab === tab.id
                ? "bg-forest text-cream shadow-sm"
                : "text-charcoal/70 hover:text-charcoal hover:bg-cream/60"
            }`}
          >
            <span>{tab.label}</span>
            {tab.count !== null && (
              <span
                className={`text-[11px] px-2 py-0.5 rounded-full font-extrabold ${
                  tab.alert
                    ? "bg-red-500 text-white"
                    : activeTab === tab.id
                    ? "bg-cream/20 text-cream"
                    : "bg-charcoal/10 text-charcoal"
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* OVERVIEW TAB */}
      {activeTab === "dashboard" && (
        <div className="space-y-8">
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
            <div className="bg-cream border border-charcoal/10 rounded-2xl p-6 shadow-sm">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-bold text-charcoal/60 uppercase">Total Revenue</span>
                <div className="w-10 h-10 rounded-xl bg-forest/10 text-forest flex items-center justify-center font-bold text-lg">
                  ₹
                </div>
              </div>
              <p className="font-display font-extrabold text-3xl text-charcoal">₹{totalRevenue}</p>
              <p className="text-xs text-charcoal/50 mt-1">From {totalOrders} total orders</p>
            </div>

            <div className="bg-cream border border-charcoal/10 rounded-2xl p-6 shadow-sm">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-bold text-charcoal/60 uppercase">Total Orders</span>
                <div className="w-10 h-10 rounded-xl bg-saffron/20 text-deep-orange flex items-center justify-center">
                  <ShoppingBag size={20} />
                </div>
              </div>
              <p className="font-display font-extrabold text-3xl text-charcoal">{totalOrders}</p>
              <p className="text-xs text-charcoal/50 mt-1">{pendingOrders} pending processing</p>
            </div>

            <div className="bg-cream border border-charcoal/10 rounded-2xl p-6 shadow-sm">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-bold text-charcoal/60 uppercase">Products</span>
                <div className="w-10 h-10 rounded-xl bg-forest/10 text-forest flex items-center justify-center">
                  <Package size={20} />
                </div>
              </div>
              <p className="font-display font-extrabold text-3xl text-charcoal">{products.length}</p>
              <p className="text-xs text-charcoal/50 mt-1">{products.length - outOfStockCount} active in stock</p>
            </div>

            <div className="bg-cream border border-charcoal/10 rounded-2xl p-6 shadow-sm">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-bold text-charcoal/60 uppercase">Out of Stock</span>
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${outOfStockCount > 0 ? "bg-red-100 text-red-600" : "bg-forest/10 text-forest"}`}>
                  <AlertCircle size={20} />
                </div>
              </div>
              <p className={`font-display font-extrabold text-3xl ${outOfStockCount > 0 ? "text-red-600" : "text-charcoal"}`}>
                {outOfStockCount}
              </p>
              <p className="text-xs text-charcoal/50 mt-1">{outOfStockCount === 0 ? "All items available" : "Requires restocking"}</p>
            </div>
          </div>

          <div className="grid lg:grid-cols-2 gap-8">
            <div className="bg-cream border border-charcoal/10 rounded-2xl p-6 shadow-sm">
              <div className="flex items-center justify-between mb-4 pb-3 border-b border-charcoal/10">
                <h2 className="font-display font-bold text-lg text-charcoal">Recent Orders</h2>
                <button
                  onClick={() => setActiveTab("orders")}
                  className="text-xs font-bold text-deep-orange hover:underline"
                >
                  View All ({orders.length}) →
                </button>
              </div>

              {orders.length === 0 ? (
                <div className="py-12 text-center text-charcoal/50">
                  <p className="text-sm">No orders received yet.</p>
                  <p className="text-xs mt-1">Orders placed on the website or added manually will appear here.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {orders.slice(0, 5).map((order) => (
                    <div key={order.orderId || order.id} className="p-3.5 bg-beige/40 rounded-xl flex items-center justify-between gap-3 text-sm">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-charcoal">#{order.orderId || order.id}</span>
                          <span className="text-xs px-2 py-0.5 bg-saffron/20 text-deep-orange font-bold rounded-md">
                            {order.status || "Pending Payment"}
                          </span>
                        </div>
                        <p className="text-xs text-charcoal/60 mt-0.5">
                          {order.customer?.name} • ₹{order.total}
                        </p>
                      </div>
                      <span className="text-xs text-charcoal/50">{order.date?.split(",")[0] || "Today"}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-cream border border-charcoal/10 rounded-2xl p-6 shadow-sm">
              <div className="flex items-center justify-between mb-4 pb-3 border-b border-charcoal/10">
                <h2 className="font-display font-bold text-lg text-charcoal">Quick Stock Toggles</h2>
                <button
                  onClick={() => setActiveTab("products")}
                  className="text-xs font-bold text-deep-orange hover:underline"
                >
                  Manage All Products →
                </button>
              </div>

              <div className="space-y-3">
                {products.map((prod) => (
                  <div key={prod.id} className="flex items-center justify-between p-3 bg-beige/40 rounded-xl">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 bg-cream rounded-lg flex items-center justify-center shrink-0">
                        <ProductImage product={prod} size={36} />
                      </div>
                      <div>
                        <p className="font-bold text-sm text-charcoal">{prod.name}</p>
                        <p className="text-xs text-charcoal/60">₹{prod.price}</p>
                      </div>
                    </div>

                    <button
                      onClick={() => toggleProductStock(prod.id)}
                      className={`text-xs font-bold px-3.5 py-1.5 rounded-full transition-colors ${
                        prod.inStock !== false
                          ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                          : "bg-red-100 text-red-700 hover:bg-red-200"
                      }`}
                    >
                      {prod.inStock !== false ? "🟢 IN STOCK" : "🔴 OUT OF STOCK"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PRODUCTS TAB */}
      {activeTab === "products" && (
        <div className="bg-cream border border-charcoal/10 rounded-2xl p-6 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 pb-4 border-b border-charcoal/10">
            <div>
              <h2 className="font-display font-bold text-xl text-charcoal">Product Catalogue & Pricing</h2>
              <p className="text-xs text-charcoal/60 mt-0.5">Toggle out of stock or update selling prices on the live store</p>
            </div>

            <button
              onClick={() => {
                setResetOtp("");
                setResetError("");
                setShowResetModal(true);
              }}
              className="text-xs font-semibold text-charcoal/60 hover:text-charcoal inline-flex items-center gap-1.5 bg-beige px-3.5 py-2 rounded-xl"
            >
              <RefreshCw size={13} /> Reset to Defaults
            </button>
          </div>

          <div className="grid gap-4">
            {products.map((prod) => (
              <div key={prod.id} className="p-4 bg-beige/40 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-16 h-16 bg-cream rounded-xl flex items-center justify-center shrink-0 border border-charcoal/10">
                    <ProductImage product={prod} size={54} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-base text-charcoal">{prod.name}</h3>
                      <span className="text-[11px] px-2 py-0.5 bg-beige rounded-md font-semibold text-charcoal/60">
                        {prod.category}
                      </span>
                    </div>
                    <p className="text-xs text-charcoal/60 mt-0.5">{prod.weight} pouch • {prod.tagline}</p>
                    <div className="flex items-center gap-3 mt-1.5">
                      <span className="font-extrabold text-forest text-sm">Selling Price: ₹{prod.price}</span>
                      <span className="text-xs text-charcoal/40 line-through">MRP: ₹{prod.mrp}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3 self-end md:self-center">
                  <button
                    onClick={() => {
                      setEditingProduct(prod);
                      setEditPrice(String(prod.price));
                      setEditMrp(String(prod.mrp));
                      setEditOtp("");
                      setEditPriceError("");
                    }}
                    className="inline-flex items-center gap-1.5 bg-cream border border-charcoal/20 hover:border-charcoal text-charcoal font-bold text-xs px-4 py-2.5 rounded-xl transition-colors"
                  >
                    <Edit2 size={13} /> Edit Price
                  </button>

                  <button
                    onClick={() => {
                      if (window.confirm(`Are you sure you want to delete ${prod.name}?`)) {
                        deleteProduct(prod.id);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 hover:bg-red-100 text-red-600 font-bold text-xs px-4 py-2.5 rounded-xl transition-colors"
                  >
                    <Trash2 size={13} /> Delete
                  </button>

                  <button
                    onClick={() => toggleProductStock(prod.id)}
                    className={`font-extrabold text-xs px-4 py-2.5 rounded-xl transition-all shadow-sm ${
                      prod.inStock !== false
                        ? "bg-emerald-600 text-white hover:bg-emerald-700"
                        : "bg-red-600 text-white hover:bg-red-700"
                    }`}
                  >
                    {prod.inStock !== false ? "IN STOCK ✓" : "OUT OF STOCK ✕"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ORDERS TAB */}
      {activeTab === "orders" && (
        <div className="space-y-6">
          <div className="bg-cream border border-charcoal/10 rounded-2xl p-6 shadow-sm">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
              <div>
                <h2 className="font-display font-bold text-xl text-charcoal">Customer Orders ({filteredOrders.length})</h2>
                <p className="text-xs text-charcoal/60 mt-0.5">Manage customer orders and dispatch updates</p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  onClick={() => setShowManualOrderModal(true)}
                  className="btn-primary rounded-full px-5 py-2.5 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Plus size={14} /> Add Manual Order
                </button>

                {orders.length > 0 && (
                  <button
                    onClick={() => {
                      if (window.confirm("Are you sure you want to clear order history?")) {
                        clearAllOrders();
                      }
                    }}
                    className="text-xs text-red-600 hover:text-red-700 font-semibold px-3 py-2 bg-red-50 rounded-xl"
                  >
                    Clear History
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-3 mb-6">
              <div className="relative flex-1 w-full">
                <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-charcoal/40" />
                <input
                  type="text"
                  placeholder="Search by Order ID, Name, or Phone..."
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 bg-beige/40 rounded-xl border border-charcoal/15 text-xs outline-none focus:border-forest"
                />
              </div>

              <div className="flex gap-1.5 overflow-x-auto w-full sm:w-auto pb-2 sm:pb-0">
                {["all", "Pending Payment", "Confirmed", "Dispatched", "Completed"].map((status) => (
                  <button
                    key={status}
                    onClick={() => setOrderFilter(status)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-colors ${
                      orderFilter === status
                        ? "bg-charcoal text-cream"
                        : "bg-beige text-charcoal/70 hover:bg-beige/80"
                    }`}
                  >
                    {status === "all" ? "All Orders" : status}
                  </button>
                ))}
              </div>
            </div>

            {filteredOrders.length === 0 ? (
              <div className="py-16 text-center text-charcoal/50">
                <ShoppingBag size={36} className="mx-auto mb-3 text-charcoal/30" />
                <p className="text-sm font-semibold">No orders found.</p>
                <p className="text-xs mt-1">Orders placed on website or entered manually will show up here.</p>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredOrders.map((order) => {
                  const orderId = order.orderId || order.id;
                  const customerPhone = order.customer?.phone || "";
                  const cleanPhone = customerPhone.replace(/[^0-9]/g, "");
                  const customerWaLink = `https://wa.me/${cleanPhone.startsWith("91") ? cleanPhone : `91${cleanPhone}`}?text=${encodeURIComponent(
                    `Hello ${order.customer?.name || "Customer"}! Your Makzen order #${orderId} (${order.status || "Confirmed"}) is being processed. Total: Rs.${order.total}.`
                  )}`;

                  return (
                    <div key={orderId} className="border border-charcoal/15 rounded-2xl p-5 bg-beige/30 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-charcoal/10">
                        <div>
                          <div className="flex items-center gap-2.5">
                            <span className="font-display font-extrabold text-base text-charcoal">#{orderId}</span>
                            <span className="text-xs text-charcoal/50">• {order.date || "Recent"}</span>
                          </div>
                          <p className="text-xs font-semibold text-charcoal/70 mt-0.5">
                            Payment: <span className="text-charcoal font-bold">{order.paymentMethod || "WhatsApp UPI / COD"}</span>
                          </p>
                        </div>

                        <div className="flex items-center gap-3">
                          <select
                            value={order.status || "Pending Payment"}
                            onChange={(e) => updateOrderStatus(orderId, e.target.value)}
                            className="bg-cream border border-charcoal/20 text-xs font-bold px-3 py-2 rounded-xl outline-none focus:border-forest"
                          >
                            <option value="Pending Payment">⏳ Pending Payment</option>
                            <option value="Confirmed">✅ Confirmed</option>
                            <option value="Dispatched">🚚 Dispatched</option>
                            <option value="Completed">🎉 Completed</option>
                            <option value="Cancelled">❌ Cancelled</option>
                          </select>

                          <button
                            onClick={() => {
                              if (window.confirm(`Delete order #${orderId}?`)) {
                                deleteOrder(orderId);
                              }
                            }}
                            className="p-2 text-charcoal/30 hover:text-red-600 transition-colors"
                            title="Delete Order"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>

                      <div className="grid md:grid-cols-2 gap-4 text-xs">
                        <div className="bg-cream p-3.5 rounded-xl border border-charcoal/10 space-y-2">
                          <p className="font-bold text-charcoal uppercase tracking-wider text-[11px]">Items Ordered</p>
                          <div className="space-y-1.5">
                            {order.items?.map((item, idx) => (
                              <div key={idx} className="flex justify-between text-charcoal/80">
                                <span>{item.qty}x {item.product?.name || "Makhana Pouch"}</span>
                                <span className="font-bold text-charcoal">₹{(item.product?.price || 190) * item.qty}</span>
                              </div>
                            ))}
                          </div>
                          <div className="pt-2 border-t border-charcoal/10 flex justify-between font-extrabold text-sm text-charcoal">
                            <span>Total Amount</span>
                            <span>₹{order.total}</span>
                          </div>
                        </div>

                        <div className="bg-cream p-3.5 rounded-xl border border-charcoal/10 space-y-1.5">
                          <p className="font-bold text-charcoal uppercase tracking-wider text-[11px]">Customer & Delivery Details</p>
                          <p className="text-charcoal font-semibold">{order.customer?.name}</p>
                          <p className="text-charcoal/70">Phone: {order.customer?.phone}</p>
                          <p className="text-charcoal/70">{order.customer?.address}, {order.customer?.city}, {order.customer?.state} - {order.customer?.pincode}</p>

                          {order.customer?.phone && (
                            <div className="pt-2">
                              <a
                                href={customerWaLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 bg-[#25D366] text-white px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-[#1EBE5D] transition-colors"
                              >
                                <MessageSquare size={13} /> WhatsApp Customer
                              </a>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SETTINGS TAB */}
      {activeTab === "settings" && (
        <div className="max-w-2xl bg-cream border border-charcoal/10 rounded-2xl p-6 md:p-8 shadow-sm space-y-8">
          <div>
            <h2 className="font-display font-bold text-xl text-charcoal">Admin & Store Settings</h2>
            <p className="text-xs text-charcoal/60 mt-0.5">Manage your admin passcode and store details</p>
          </div>

          <form onSubmit={handleUpdatePasscode} className="space-y-4 pt-2">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm text-charcoal">Change Admin Passcode</h3>
              <span className="text-[11px] font-semibold text-forest flex items-center gap-1">
                <ShieldCheck size={13} /> SHA-256 salted
              </span>
            </div>

            <div className="space-y-3">
              <input
                type="password"
                maxLength={32}
                required
                autoComplete="current-password"
                placeholder="Current passcode"
                value={currentPinInput}
                onChange={(e) => setCurrentPinInput(e.target.value)}
                className="w-full bg-beige/40 px-4 py-3 rounded-xl border border-charcoal/15 text-sm outline-none focus:border-forest"
              />
              <div className="grid sm:grid-cols-2 gap-3">
                <input
                  type="password"
                  maxLength={32}
                  required
                  autoComplete="new-password"
                  placeholder="New passcode (min 6 chars)"
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value)}
                  className="w-full bg-beige/40 px-4 py-3 rounded-xl border border-charcoal/15 text-sm outline-none focus:border-forest"
                />
                <input
                  type="password"
                  maxLength={32}
                  required
                  autoComplete="new-password"
                  placeholder="Confirm new passcode"
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value)}
                  className="w-full bg-beige/40 px-4 py-3 rounded-xl border border-charcoal/15 text-sm outline-none focus:border-forest"
                />
              </div>
              <button
                type="submit"
                disabled={savingPin}
                className="btn-primary rounded-xl px-6 py-3 text-xs font-bold disabled:opacity-50"
              >
                {savingPin ? "Updating..." : "Update Passcode"}
              </button>
            </div>
            <p className="text-[11px] text-charcoal/50">
              Use at least 6 characters (letters and numbers recommended). Sessions lock automatically after 15 minutes of inactivity or when you close the browser.
            </p>
          </form>

          <div className="space-y-4 pt-6 border-t border-charcoal/10">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-sm text-charcoal flex items-center gap-1.5">
                <Smartphone size={15} className="text-forest" /> Price-Change OTP Protection
              </h3>
              <span
                className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                  totpEnabled ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                }`}
              >
                {totpEnabled ? "Active" : "Not Set Up"}
              </span>
            </div>

            {totpEnabled ? (
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 space-y-3 text-xs text-emerald-900">
                <p className="font-semibold">
                  Every product price or MRP change requires a live 6-digit code from your Authenticator app.
                </p>
                {!showDisableTotp ? (
                  <button
                    type="button"
                    onClick={() => setShowDisableTotp(true)}
                    className="text-xs font-bold text-red-700 hover:underline"
                  >
                    Disable / Reset Authenticator OTP
                  </button>
                ) : (
                  <form onSubmit={handleDisableTotp} className="space-y-3 pt-2 border-t border-emerald-200">
                    <div className="grid sm:grid-cols-2 gap-3">
                      <input
                        type="password"
                        required
                        placeholder="Current admin passcode"
                        value={disablePasscode}
                        onChange={(e) => setDisablePasscode(e.target.value)}
                        className="w-full bg-white px-3.5 py-2.5 rounded-xl border border-charcoal/15 text-xs outline-none focus:border-forest"
                      />
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        required
                        placeholder="Current 6-digit OTP"
                        value={disableOtp}
                        onChange={(e) => setDisableOtp(e.target.value.replace(/[^0-9]/g, ""))}
                        className="w-full bg-white px-3.5 py-2.5 rounded-xl border border-charcoal/15 text-xs font-bold tracking-widest outline-none focus:border-forest"
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShowDisableTotp(false);
                          setDisablePasscode("");
                          setDisableOtp("");
                        }}
                        className="px-4 py-2 rounded-xl bg-beige text-charcoal/70 font-bold text-xs"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={disableBusy}
                        className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs disabled:opacity-50"
                      >
                        {disableBusy ? "Verifying..." : "Confirm Disable OTP"}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            ) : !setupQrUrl ? (
              <div className="bg-beige/50 border border-charcoal/10 rounded-xl p-4 space-y-3">
                <p className="text-xs text-charcoal/75">
                  Link Google Authenticator, Authy, or Apple Passwords so nobody can change prices without your phone.
                </p>
                <button
                  type="button"
                  disabled={setupBusy}
                  onClick={handleStartTotpSetup}
                  className="btn-primary rounded-xl px-5 py-2.5 text-xs font-bold disabled:opacity-50"
                >
                  {setupBusy ? "Generating QR..." : "Set Up Authenticator OTP"}
                </button>
                {setupError && <p className="text-xs font-semibold text-red-600">{setupError}</p>}
              </div>
            ) : (
              <form onSubmit={handleConfirmTotpSetup} className="bg-beige/50 border border-charcoal/15 rounded-xl p-4 space-y-4">
                <p className="text-xs font-semibold text-charcoal">
                  1. Scan this QR code in Google Authenticator, Authy, or Apple Passwords:
                </p>
                <div className="flex flex-col sm:flex-row items-center gap-4">
                  <img
                    src={setupQrUrl}
                    alt="Authenticator QR Code"
                    className="w-36 h-36 rounded-xl border border-charcoal/15 bg-white p-1.5"
                  />
                  <div className="space-y-2 text-xs text-charcoal/75 flex-1">
                    <p className="font-semibold text-charcoal">Or enter setup key manually:</p>
                    <div className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-charcoal/15 font-mono text-[11px] break-all">
                      <span className="flex-1">{setupSecret}</span>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(setupSecret);
                          showToast("Setup key copied!");
                        }}
                        className="text-forest hover:text-saffron shrink-0"
                        title="Copy key"
                      >
                        <Copy size={14} />
                      </button>
                    </div>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-bold text-charcoal/70 mb-1 block">
                    2. Enter the 6-digit code shown in your app *
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      autoComplete="one-time-code"
                      placeholder="123456"
                      value={setupOtpInput}
                      onChange={(e) => {
                        setSetupOtpInput(e.target.value.replace(/[^0-9]/g, ""));
                        setSetupError("");
                      }}
                      className="flex-1 bg-white px-4 py-2.5 rounded-xl border border-charcoal/15 text-sm font-bold tracking-[4px] outline-none focus:border-forest"
                    />
                    <button
                      type="submit"
                      disabled={setupBusy}
                      className="btn-primary rounded-xl px-5 text-xs font-bold disabled:opacity-50"
                    >
                      {setupBusy ? "Verifying..." : "Verify & Enable"}
                    </button>
                  </div>
                  {setupError && <p className="text-xs font-semibold text-red-600 mt-1.5">{setupError}</p>}
                </div>
              </form>
            )}
          </div>

          <div className="space-y-4 pt-6 border-t border-charcoal/10">
            <h3 className="font-bold text-sm text-charcoal">WhatsApp Order Phone Number</h3>
            <div className="flex gap-3">
              <input
                type="text"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="+91 70009 09219"
                className="w-full bg-beige/40 px-4 py-3 rounded-xl border border-charcoal/15 text-sm outline-none focus:border-forest"
              />
              <button
                onClick={() => {
                  const clean = newPhone.replace(/[^0-9]/g, "");
                  updateSettings({ phone: newPhone, waNumber: clean });
                  showToast("Store contact number updated!");
                }}
                className="btn-primary rounded-xl px-6 text-xs font-bold shrink-0"
              >
                Save Phone
              </button>
            </div>
            <p className="text-[11px] text-charcoal/50">Orders submitted by customers are directed to this WhatsApp number.</p>
          </div>
        </div>
      )}

      {/* EDIT PRICE MODAL */}
      {editingProduct && (
        <div className="fixed inset-0 bg-charcoal/60 z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-cream rounded-3xl p-6 max-w-md w-full shadow-2xl border border-charcoal/15 my-8">
            <div className="flex items-center justify-between pb-4 border-b border-charcoal/10 mb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-beige rounded-xl flex items-center justify-center">
                  <ProductImage product={editingProduct} size={32} />
                </div>
                <h3 className="font-bold text-base text-charcoal">Edit {editingProduct.name}</h3>
              </div>
              <button onClick={() => setEditingProduct(null)} className="p-1 hover:text-saffron">
                <X size={18} />
              </button>
            </div>

            {!totpEnabled ? (
              <div className="space-y-4">
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-900">
                  <p className="font-bold mb-0.5">Authenticator OTP Setup Required</p>
                  <p>Link Google Authenticator, Authy, or Apple Passwords once to require a 6-digit OTP on every price change.</p>
                </div>

                {!setupQrUrl ? (
                  <div className="space-y-3">
                    <button
                      type="button"
                      disabled={setupBusy}
                      onClick={handleStartTotpSetup}
                      className="btn-primary w-full py-3 text-xs font-bold rounded-full disabled:opacity-50"
                    >
                      {setupBusy ? "Generating QR Code..." : "Set Up Authenticator OTP Now"}
                    </button>
                    {setupError && <p className="text-xs font-semibold text-red-600">{setupError}</p>}
                  </div>
                ) : (
                  <form onSubmit={handleConfirmTotpSetup} className="space-y-4">
                    <div className="flex flex-col items-center gap-3 bg-beige/40 p-4 rounded-2xl border border-charcoal/10">
                      <img
                        src={setupQrUrl}
                        alt="Authenticator QR Code"
                        className="w-40 h-40 rounded-xl border border-charcoal/15 bg-white p-1.5"
                      />
                      <div className="w-full text-[11px] text-charcoal/70 text-center">
                        <p className="font-semibold mb-1">Manual Key:</p>
                        <div className="flex items-center justify-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-charcoal/15 font-mono break-all">
                          <span>{setupSecret}</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(setupSecret);
                              showToast("Setup key copied!");
                            }}
                            className="text-forest hover:text-saffron shrink-0"
                          >
                            <Copy size={13} />
                          </button>
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-bold text-charcoal/70 mb-1 block">
                        Enter 6-digit Authenticator OTP *
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        required
                        autoComplete="one-time-code"
                        placeholder="123456"
                        value={setupOtpInput}
                        onChange={(e) => {
                          setSetupOtpInput(e.target.value.replace(/[^0-9]/g, ""));
                          setSetupError("");
                        }}
                        className="w-full text-center tracking-[6px] font-bold text-lg bg-white px-4 py-3 rounded-xl border border-charcoal/20 outline-none focus:border-forest"
                      />
                      {setupError && <p className="text-xs font-semibold text-red-600 mt-1.5">{setupError}</p>}
                    </div>

                    <div className="flex gap-3">
                      <button
                        type="button"
                        onClick={() => setEditingProduct(null)}
                        className="flex-1 py-3 text-xs font-bold rounded-full bg-beige text-charcoal/70"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={setupBusy}
                        className="flex-1 btn-primary py-3 text-xs font-bold rounded-full shadow-sm disabled:opacity-50"
                      >
                        {setupBusy ? "Verifying..." : "Verify & Enable"}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            ) : (
              <form onSubmit={handleSaveProductEdit} className="space-y-4">
                <div>
                  <label className="text-xs font-bold text-charcoal/70 mb-1 block">Selling Price (₹) *</label>
                  <input
                    type="number"
                    required
                    value={editPrice}
                    onChange={(e) => setEditPrice(e.target.value)}
                    className="w-full bg-beige/40 px-4 py-3 rounded-xl border border-charcoal/15 text-sm font-bold outline-none focus:border-forest"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-charcoal/70 mb-1 block">MRP (Crossed-out Price ₹)</label>
                  <input
                    type="number"
                    value={editMrp}
                    onChange={(e) => setEditMrp(e.target.value)}
                    className="w-full bg-beige/40 px-4 py-3 rounded-xl border border-charcoal/15 text-sm outline-none focus:border-forest"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-charcoal/70 mb-1 flex items-center gap-1.5">
                    <Smartphone size={13} className="text-forest" /> Authenticator OTP (6-digit code) *
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    autoComplete="one-time-code"
                    placeholder="Enter 6-digit OTP"
                    value={editOtp}
                    onChange={(e) => {
                      setEditOtp(e.target.value.replace(/[^0-9]/g, ""));
                      setEditPriceError("");
                    }}
                    className="w-full text-center tracking-[6px] font-bold text-lg bg-white px-4 py-3 rounded-xl border border-charcoal/20 outline-none focus:border-forest"
                  />
                  {editPriceError && (
                    <p className="text-xs font-semibold text-red-600 mt-1.5">{editPriceError}</p>
                  )}
                </div>

                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setEditingProduct(null)}
                    className="flex-1 py-3 text-xs font-bold rounded-full bg-beige text-charcoal/70"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingPrice}
                    className="flex-1 btn-primary py-3 text-xs font-bold rounded-full shadow-sm disabled:opacity-50"
                  >
                    {savingPrice ? "Verifying OTP..." : "Save Changes"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* RESET CATALOGUE OTP MODAL */}
      {showResetModal && (
        <div className="fixed inset-0 bg-charcoal/60 z-50 flex items-center justify-center p-4">
          <div className="bg-cream rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-charcoal/15">
            <div className="flex items-center justify-between pb-3 border-b border-charcoal/10 mb-4">
              <h3 className="font-bold text-base text-charcoal">Reset Catalogue to Defaults</h3>
              <button onClick={() => setShowResetModal(false)} className="p-1 hover:text-saffron">
                <X size={18} />
              </button>
            </div>

            {!totpEnabled ? (
              <div className="space-y-4">
                <p className="text-xs text-charcoal/70">
                  Set up Authenticator OTP in Store Settings first before resetting prices.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowResetModal(false)}
                    className="flex-1 py-2.5 text-xs font-bold rounded-full bg-beige text-charcoal/70"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowResetModal(false);
                      setActiveTab("settings");
                    }}
                    className="flex-1 btn-primary py-2.5 text-xs font-bold rounded-full"
                  >
                    Go to Settings
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleConfirmResetCatalogue} className="space-y-4">
                <p className="text-xs text-charcoal/70">
                  This will restore all product prices and stock statuses to defaults. Enter your 6-digit Authenticator OTP to confirm.
                </p>
                <div>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    autoComplete="one-time-code"
                    placeholder="Enter 6-digit OTP"
                    value={resetOtp}
                    onChange={(e) => {
                      setResetOtp(e.target.value.replace(/[^0-9]/g, ""));
                      setResetError("");
                    }}
                    className="w-full text-center tracking-[6px] font-bold text-lg bg-white px-4 py-3 rounded-xl border border-charcoal/20 outline-none focus:border-forest"
                  />
                  {resetError && <p className="text-xs font-semibold text-red-600 mt-1.5">{resetError}</p>}
                </div>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => setShowResetModal(false)}
                    className="flex-1 py-2.5 text-xs font-bold rounded-full bg-beige text-charcoal/70"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={resettingCatalog}
                    className="flex-1 btn-primary py-2.5 text-xs font-bold rounded-full disabled:opacity-50"
                  >
                    {resettingCatalog ? "Resetting..." : "Confirm Reset"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* MANUAL ORDER MODAL */}
      {showManualOrderModal && (
        <div className="fixed inset-0 bg-charcoal/60 z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-cream rounded-3xl p-6 max-w-lg w-full shadow-2xl border border-charcoal/15 my-8">
            <div className="flex items-center justify-between pb-4 border-b border-charcoal/10 mb-4">
              <h3 className="font-display font-bold text-lg text-charcoal">Add Manual / In-Person Order</h3>
              <button onClick={() => setShowManualOrderModal(false)} className="p-1 hover:text-saffron">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateManualOrder} className="space-y-4">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-charcoal/70 mb-1 block">Customer Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Ramesh Kumar"
                    value={manualOrder.name}
                    onChange={(e) => setManualOrder({ ...manualOrder, name: e.target.value })}
                    className="w-full bg-beige/40 px-3.5 py-2.5 rounded-xl border border-charcoal/15 text-xs outline-none focus:border-forest"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-charcoal/70 mb-1 block">Phone Number *</label>
                  <input
                    type="tel"
                    required
                    placeholder="+91 9876543210"
                    value={manualOrder.phone}
                    onChange={(e) => setManualOrder({ ...manualOrder, phone: e.target.value })}
                    className="w-full bg-beige/40 px-3.5 py-2.5 rounded-xl border border-charcoal/15 text-xs outline-none focus:border-forest"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-charcoal/70 mb-1 block">Select Product</label>
                <select
                  value={manualOrder.productId}
                  onChange={(e) => setManualOrder({ ...manualOrder, productId: e.target.value })}
                  className="w-full bg-beige/40 px-3.5 py-2.5 rounded-xl border border-charcoal/15 text-xs font-semibold outline-none focus:border-forest"
                >
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — ₹{p.price}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-charcoal/70 mb-1 block">Quantity</label>
                  <input
                    type="number"
                    min="1"
                    value={manualOrder.qty}
                    onChange={(e) => setManualOrder({ ...manualOrder, qty: Math.max(1, Number(e.target.value)) })}
                    className="w-full bg-beige/40 px-3.5 py-2.5 rounded-xl border border-charcoal/15 text-xs outline-none focus:border-forest"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-charcoal/70 mb-1 block">Payment Method</label>
                  <select
                    value={manualOrder.paymentMethod}
                    onChange={(e) => setManualOrder({ ...manualOrder, paymentMethod: e.target.value })}
                    className="w-full bg-beige/40 px-3.5 py-2.5 rounded-xl border border-charcoal/15 text-xs outline-none focus:border-forest"
                  >
                    <option value="Cash on Delivery (COD)">Cash on Delivery</option>
                    <option value="UPI / Online Paid">UPI / Online Paid</option>
                    <option value="In-Store Cash">In-Store Cash</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-charcoal/70 mb-1 block">Delivery Street Address</label>
                <textarea
                  rows={2}
                  placeholder="Address or Shop Pickup"
                  value={manualOrder.address}
                  onChange={(e) => setManualOrder({ ...manualOrder, address: e.target.value })}
                  className="w-full bg-beige/40 px-3.5 py-2.5 rounded-xl border border-charcoal/15 text-xs outline-none focus:border-forest resize-none"
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowManualOrderModal(false)}
                  className="flex-1 py-3 text-xs font-bold rounded-full bg-beige text-charcoal/70"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 btn-primary py-3 text-xs font-bold rounded-full shadow-sm"
                >
                  Create Order
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}