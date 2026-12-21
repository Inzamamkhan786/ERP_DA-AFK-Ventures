import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { DfChallans, DfInvoices, DfOverview, DfPayments, DfReturns } from './pages/DirectFulfilment';
import { isDfPath, useWorkspaceView } from './lib/workspaceView';
import { useAuth } from './auth/AuthContext';
import { Layout } from './components/Layout';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { Items } from './pages/Items';
import { MasterSkus } from './pages/MasterSkus';
import { MasterSkuView } from './pages/MasterSkuView';
import { ItemUploadView } from './pages/ItemUploadView';
import { MasterData } from './pages/MasterData';
import { PurchaseOrders as SalesOrders } from './pages/PurchaseOrders';
import { PurchaseOrderView as SalesOrderView } from './pages/PurchaseOrderView';
import { VendorPos } from './pages/VendorPos';
import { PrePurchaseOrders } from './pages/PrePurchaseOrders';
import { VendorStock } from './pages/VendorStock';
import { VendorPoView } from './pages/VendorPoView';
import { Dispatches } from './pages/Dispatches';
import { DispatchView } from './pages/DispatchView';
import { GrnShortages } from './pages/GrnShortages';
import { Outwards } from './pages/Outwards';
import { OutwardView } from './pages/OutwardView';
import { WarehouseStock } from './pages/WarehouseStock';
import { Payments } from './pages/Payments';
import { VendorDispatches } from './pages/VendorDispatches';
import { VendorPoDispatches } from './pages/VendorPoDispatches';
import { Vendors } from './pages/Vendors';
import { VendorView } from './pages/VendorView';
import { Settings } from './pages/Settings';
import { usePpoEnabled } from './lib/settings';

const VendorDashboard = lazy(() =>
  import('./pages/VendorDashboard').then(({ VendorDashboard }) => ({ default: VendorDashboard })),
);

export default function App() {
  const { user, loading } = useAuth();
  const ppoEnabled = usePpoEnabled();
  const location = useLocation();
  const workspaceView = useWorkspaceView();
  const vendorDf = user?.role === 'VENDOR' && (workspaceView === 'DF' || isDfPath(location.pathname));
  const signedIn = Boolean(user);
  const wasSignedIn = useRef(signedIn);

  useLayoutEffect(() => {
    const screen = document.getElementById('startup-screen');
    if (loading || !screen) return;

    const afterLogin = screen.hidden && signedIn && !wasSignedIn.current;
    wasSignedIn.current = signedIn;
    if (screen.hidden && !afterLogin) return;

    const root = document.getElementById('root');
    screen.hidden = false;
    if (root) root.inert = true;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const reveal = () => {
      screen.hidden = true;
      if (root) root.inert = false;
    };
    if (reducedMotion) {
      reveal();
      return;
    }

    let fade: Animation | undefined;
    const timeout = window.setTimeout(() => {
      fade = screen.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 220,
        easing: 'ease-out',
        fill: 'forwards',
      });
      void fade.finished.then(() => {
        reveal();
        fade?.cancel();
      }, () => {});
    }, afterLogin ? 550 : Math.max(0, 550 - performance.now()));

    return () => {
      window.clearTimeout(timeout);
      fade?.cancel();
    };
  }, [loading, signedIn]);

  if (loading) return null;

  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={user.role === 'VENDOR'
          ? vendorDf ? <Navigate to="/df" replace /> : <Suspense fallback={<div className="card empty-list" role="status">Loading overview…</div>}><VendorDashboard /></Suspense>
          : user.role === 'WAREHOUSE' ? <Navigate to="/dispatches" replace /> : <Overview />}
        />
        {user.role !== 'WAREHOUSE' && (
          <>
            <Route path="df" element={<DfOverview />} />
            <Route path="df/challans" element={<DfChallans />} />
            <Route path="df/invoices" element={<DfInvoices />} />
            <Route path="df/returns" element={<DfReturns />} />
            <Route path="df/payments" element={<DfPayments />} />
          </>
        )}
        {user.role === 'WAREHOUSE' ? (
          // warehouse: inward from vendors, outward to Cocoblue — no prices or master data
          <>
            <Route path="dispatches" element={<Dispatches />} />
            <Route path="dispatches/:id" element={<DispatchView />} />
            <Route path="grn-shortages" element={<GrnShortages />} />
            <Route path="outwards" element={<Outwards />} />
            <Route path="outwards/:id" element={<OutwardView />} />
            <Route path="warehouse-stock" element={<WarehouseStock />} />
          </>
        ) : user.role === 'VENDOR' && vendorDf ? (
          <>
            {['stock', 'pre-purchase-orders', 'purchase-orders', 'purchase-orders/:id', 'dispatches', 'dispatches/po/:id', 'dispatches/:id', 'grn-shortages', 'payments']
              .map((path) => <Route key={path} path={path} element={<Navigate to="/df" replace />} />)}
          </>
        ) : user.role === 'VENDOR' ? (
          <>
            <Route path="stock" element={<VendorStock />} />
            {ppoEnabled && <Route path="pre-purchase-orders" element={<PrePurchaseOrders />} />}
            <Route path="purchase-orders" element={<VendorPos />} />
            <Route path="purchase-orders/:id" element={<VendorPoView />} />
            <Route path="dispatches" element={<VendorDispatches />} />
            <Route path="dispatches/po/:id" element={<VendorPoDispatches />} />
            <Route path="dispatches/:id" element={<DispatchView />} />
            <Route path="grn-shortages" element={<GrnShortages />} />
            <Route path="payments" element={<Payments />} />
          </>
        ) : (
          <>
            <Route path="sales-orders" element={<SalesOrders />} />
            <Route path="sales-orders/:id" element={<SalesOrderView />} />
            {ppoEnabled && <Route path="pre-purchase-orders" element={<PrePurchaseOrders />} />}
            <Route path="purchase-orders" element={<VendorPos />} />
            <Route path="purchase-orders/:id" element={<VendorPoView />} />
            <Route path="dispatches" element={<Dispatches />} />
            <Route path="dispatches/:id" element={<DispatchView />} />
            <Route path="grn-shortages" element={<GrnShortages />} />
            <Route path="outwards" element={<Outwards />} />
            <Route path="outwards/:id" element={<OutwardView />} />
            <Route path="warehouse-stock" element={<WarehouseStock />} />
            <Route path="payments" element={<Payments />} />
            <Route path="vendors" element={<Vendors />} />
            <Route path="vendors/:id" element={<VendorView />} />
            <Route path="master-data" element={<MasterData />} />
            <Route path="config" element={<Navigate to="/master-data" replace />} />
            <Route path="items" element={<Items />} />
            <Route path="master-skus" element={<MasterSkus />} />
            <Route path="master-skus/:masterSku" element={<MasterSkuView />} />
            <Route path="items/history" element={<Navigate to="/items?tab=history" replace />} />
            <Route path="items/history/:id" element={<ItemUploadView />} />
          </>
        )}
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
