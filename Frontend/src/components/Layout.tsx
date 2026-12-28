import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { FieldFocus } from './FieldFocus';
import { Logo } from './Logo';
import { ResponsiveTables } from './ResponsiveTables';
import { TabMotion } from './TabMotion';
import type { Role } from '../lib/types';
import { STAFF_NAV } from '../lib/nav';
import { usePpoEnabled } from '../lib/settings';
import { ThemeToggle } from '../theme/Theme';
import { api } from '../lib/api';
import { subscribeLive } from '../lib/live';
import { isDfPath, setWorkspaceView, useWorkspaceView, type WorkspaceView } from '../lib/workspaceView';
import '../styles/df.css';

function ViewSwitch({ view, onChange }: { view: WorkspaceView; onChange: (view: WorkspaceView) => void }) {
  return (
    <div className="view-switch" role="group" aria-label="PO or DF view">
      <button type="button" aria-pressed={view === 'PO'} onClick={() => onChange('PO')}>PO</button>
      <button type="button" aria-pressed={view === 'DF'} onClick={() => onChange('DF')}>DF</button>
    </div>
  );
}

const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Admin',
  SALES: 'Sales',
  PURCHASE: 'Purchase',
  WAREHOUSE: 'Warehouse',
  ACCOUNTS: 'Accounts',
  VENDOR: 'Vendor',
};

const ICONS = {
  home: <path d="M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1V11Z" />,
  items: <path d="M21 8 12 3 3 8l9 5 9-5ZM3 8v8l9 5 9-5V8M12 13v8" />,
  orders: <path d="M7 3h10a2 2 0 0 1 2 2v16l-3-2-2 2-2-2-2 2-2-2-3 2V5a2 2 0 0 1 2-2Zm1 5h8M8 12h8" />,
  /* parcel on its way: the vendor sends it straight to the customer */
  send: <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z" />,
  /* bill with a rupee sign */
  invoice: (
    <>
      <path d="M6 2h9l5 5v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Zm8 0v6h6" />
      <path d="M9 11h6M9 14h6M9 11c4 0 4 6 0 6l4 3" />
    </>
  ),
  po: (
    <>
      <path d="M9 3h6a1 1 0 0 1 1 1v1h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2V4a1 1 0 0 1 1-1Z" />
      <path d="M9 11h6M9 15h4" />
    </>
  ),
  ppo: (
    <>
      <path d="M9 3h6a1 1 0 0 1 1 1v1h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2V4a1 1 0 0 1 1-1Z" />
      <path d="m9 13 2 2 4-4" />
    </>
  ),
  vendors: <path d="M3 21V8l9-5 9 5v13M9 21v-6h6v6M3 21h18" />,
  truck: (
    <>
      <path d="M3 6h11v10H3zM14 9h4l3 3v4h-7" />
      <circle cx="7" cy="18" r="2" />
      <circle cx="17" cy="18" r="2" />
    </>
  ),
  outward: (
    <>
      <path d="M3 7h11v10H3zM14 10h4l3 3v4h-7" />
      <path d="M8 12h12M16 8l4 4-4 4" />
      <circle cx="7" cy="19" r="2" />
      <circle cx="17" cy="19" r="2" />
    </>
  ),
  shortage: (
    <>
      <path d="M12 3 3 20h18L12 3Z" />
      <path d="M12 9v5" />
      <path d="M12 17h.01" />
    </>
  ),
  payments: (
    <>
      <path d="M4 7h16v11H4z" />
      <path d="M4 10h16" />
      <path d="M8 15h3" />
    </>
  ),
  config: (
    <>
      <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" />
      <circle cx="15" cy="6" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="17" cy="18" r="2" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />
    </>
  ),
};

/** A sidebar link with its icon in front of the label. */
function NavItem({ to, icon, end, active, children }: { to: string; icon: keyof typeof ICONS; end?: boolean; active?: boolean; children: string }) {
  return (
    <NavLink to={to} end={end} className={active ? 'active' : undefined} {...(active ? { 'aria-current': 'page' as const } : {})}>
      <svg className="nav-icon" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {ICONS[icon]}
      </svg>
      {children}
    </NavLink>
  );
}

export function Layout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const savedView = useWorkspaceView();
  const isVendor = user?.role === 'VENDOR';
  const isStaff = Boolean(user && user.role !== 'VENDOR' && user.role !== 'WAREHOUSE');
  const dfPath = isDfPath(location.pathname);
  const view: WorkspaceView = dfPath ? 'DF' : (isVendor || isStaff) ? savedView : 'PO';
  const dfView = (isVendor || isStaff) && view === 'DF';

  const leavingDf = useRef(false);
  const [viewLoading, setViewLoading] = useState<WorkspaceView | null>(null);
  const [viewLoadingLeaving, setViewLoadingLeaving] = useState(false);
  const viewLoadingStarted = useRef(0);
  const viewLoadingDone = useRef(0);

  useEffect(() => {
    if (!isVendor && !isStaff) return;
    if (dfPath) {
      // While the switch back to PO is leaving a DF page, keep the PO choice.
      if (!leavingDf.current && savedView !== 'DF') setWorkspaceView('DF');
    } else {
      leavingDf.current = false;
    }
  }, [isVendor, isStaff, dfPath, savedView]);

  const onFinance = location.pathname === '/payments' || location.pathname === '/df/payments';
  const showViewSwitch = isVendor || isStaff;

  const changeView = (next: WorkspaceView) => {
    if (next === view || viewLoading) return;
    viewLoadingStarted.current = performance.now();
    setViewLoadingLeaving(false);
    setViewLoading(next);
    if (next === 'PO') leavingDf.current = true;
    setWorkspaceView(next);
    if (next === 'DF') navigate(isStaff && onFinance ? '/df/payments' : '/df');
    else if (dfPath) navigate(isStaff && onFinance ? '/payments' : '/');
    else leavingDf.current = false;
  };

  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!viewLoading) return;
    const check = window.setInterval(() => {
      const elapsed = performance.now() - viewLoadingStarted.current;
      const onDestination = viewLoading === 'DF' ? isDfPath(location.pathname) : !isDfPath(location.pathname);
      const content = main.current;
      const contentLoading = !content || content.childElementCount === 0 || Boolean(
        content.querySelector('.table-loading, .vendor-dashboard-loading'),
      ) || (content.textContent ?? '').includes('Loading overview…');
      const ready = onDestination && !contentLoading && elapsed >= 650;
      if (!ready && elapsed < 8000) return;

      window.clearInterval(check);
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setViewLoading(null);
        return;
      }
      setViewLoadingLeaving(true);
      viewLoadingDone.current = window.setTimeout(() => {
        setViewLoading(null);
        setViewLoadingLeaving(false);
      }, 220);
    }, 80);
    return () => window.clearInterval(check);
  }, [viewLoading, location.pathname]);

  useEffect(() => () => window.clearTimeout(viewLoadingDone.current), []);
  const previousPath = useRef(location.pathname);
  const nav = useRef<HTMLElement>(null);
  /** Where the highlighted sidebar link was, so the highlight can slide from there. */
  const activeTop = useRef<number | null>(null);

  // opening another page: it fades in and rises into place, and the sidebar highlight slides to its link.
  // Runs before the browser paints, so the new page never shows for a frame first.
  useLayoutEffect(() => {
    const link = nav.current?.querySelector<HTMLElement>('a.active');
    const from = activeTop.current;
    activeTop.current = link?.offsetTop ?? null;
    if (previousPath.current === location.pathname) return;
    previousPath.current = location.pathname;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timing = { duration: 380, easing: 'cubic-bezier(.22, 1, .36, 1)' };
    const running = [main.current?.animate([{ opacity: 0, translate: '0 18px' }, { opacity: 1, translate: '0 0' }], timing)];
    if (link && from !== null && from !== link.offsetTop) {
      for (const pseudoElement of ['::before', '::after']) {
        running.push(link.animate([{ translate: `0 ${from - link.offsetTop}px` }, { translate: '0 0' }], { ...timing, pseudoElement }));
      }
    }
    return () => running.forEach((animation) => animation?.cancel());
  }, [location.pathname]);
  /** Phones: the sidebar is a drawer opened from the menu button. */
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const ppoEnabled = usePpoEnabled();
  /** Centralised DF: goods on the way to the AFK warehouse. */
  const [central, setCentral] = useState(0);
  useEffect(() => {
    if (user?.role !== 'ADMIN' && user?.role !== 'WAREHOUSE') return;
    const refresh = () => {
      void api<{ count: number }>('/df-central/pending').then((r) => setCentral(r.count)).catch(() => {});
    };
    refresh();
    return subscribeLive(refresh);
  }, [user?.role]);
  const receivingLabel = central ? `Centralised Receiving (${central})` : 'Centralised Receiving';
  useEffect(() => {
    if (!ppoEnabled || (user?.role !== 'ADMIN' && user?.role !== 'VENDOR')) return;
    // admin: unread vendor replies; vendor: Pre Purchase Orders still waiting for its reply
    const refresh = () => {
      if (user.role === 'VENDOR') {
        void api<{ requests: { status: string; salesOrder?: { id?: string; poNo?: string } }[] }>('/segregation/mine')
          .then((r) => {
            // badge = open PPOs (one per sales order), not individual SKU lines
            const open = new Set(
              r.requests
                .filter((x) => x.status === 'PENDING')
                .map((x) => x.salesOrder?.id || x.salesOrder?.poNo || x.status),
            );
            setUnread(open.size);
          })
          .catch(() => {});
      } else {
        void api<{ notifications: { readAt: string | null }[] }>('/segregation/notifications').then((r) => setUnread(r.notifications.filter((n) => !n.readAt).length)).catch(() => {});
      }
    };
    refresh();
    // the bell count updates the moment a vendor replies (the live module also re-checks every 30 seconds)
    const unsubscribe = subscribeLive(refresh);
    window.addEventListener('acknowledgements-changed', refresh);
    return () => { unsubscribe(); window.removeEventListener('acknowledgements-changed', refresh); };
  }, [user?.role, location.pathname, ppoEnabled]);
  const hidden = user?.role === 'ADMIN' ? user.hiddenNav ?? [] : [];
  const staffNav = STAFF_NAV.filter((item) => !hidden.includes(item.key) && (ppoEnabled || item.key !== 'pre-purchase-orders'));
  const sharedNav = staffNav.filter((item) => item.key === 'items' || item.key === 'master-skus' || item.key === 'warehouse-stock' || item.key === 'vendors' || item.key === 'config');
  const pageName = location.pathname.startsWith('/items') ? 'Items' :
    location.pathname.startsWith('/master-skus') ? 'Master SKUs' :
    location.pathname.startsWith('/sales-orders') ? 'Sales orders' :
    location.pathname.startsWith('/pre-purchase-orders') ? 'Pre Purchase Orders' :
    location.pathname.startsWith('/purchase-orders') ? 'Purchase orders' :
    location.pathname.startsWith('/dispatches') ? (user?.role === 'VENDOR' ? 'Dispatches' : 'Inward') :
    location.pathname.startsWith('/inward-report') || location.pathname.startsWith('/df/inward') ? 'Inward report' :
    location.pathname.startsWith('/grn-shortages') ? 'GRN shortages' :
    location.pathname.startsWith('/outwards') ? 'Outward' :
    location.pathname.startsWith('/warehouse-stock') ? 'Warehouse stock' :
    location.pathname.startsWith('/payments') ? (user?.role === 'VENDOR' ? 'Payments' : 'Finance') :
    location.pathname.startsWith('/vendors') ? 'Vendors' :
    location.pathname.startsWith('/stock') ? 'My stock' :
    location.pathname.startsWith('/master-data') ? 'Master data' :
    location.pathname.startsWith('/settings') ? 'Settings' :
    location.pathname === '/df' ? 'Direct Fulfilment' :
    location.pathname.startsWith('/df/centralised') ? 'Centralised Orders' :
    location.pathname.startsWith('/df/receiving') ? 'Centralised Receiving' :
    location.pathname.startsWith('/df/manifest') ? 'Self-Shipped Orders' :
    location.pathname.startsWith('/df/challans') ? 'Self-Shipped Orders' :
    location.pathname.startsWith('/df/invoices') ? 'Invoices' :
    location.pathname.startsWith('/df/returns') ? 'Return' :
    location.pathname.startsWith('/df/payments') ? (isStaff ? 'Finance' : 'Payments') : 'Overview';

  return (
    <div className="shell">
      <ResponsiveTables />
      <TabMotion />
      <FieldFocus />
      <header className="mobilebar">
        <button type="button" className="menu-btn" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
        <Logo />
        {showViewSwitch && <ViewSwitch view={view} onChange={changeView} />}
        <ThemeToggle />
      </header>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <aside className={open ? 'sidebar open' : 'sidebar'}>
        <div className="brand">
          <Logo />
        </div>
        <nav className="nav" aria-label="Primary" ref={nav} onClick={() => setOpen(false)}>
          {user?.role === 'WAREHOUSE' ? (
            <>
              <span className="nav-group-label">Warehouse</span>
              <NavItem to="/dispatches" icon="truck">Inward (GRN)</NavItem>
              <NavItem to="/grn-shortages" icon="shortage">GRN shortages</NavItem>
              <NavItem to="/outwards" icon="outward">Outward (GRN)</NavItem>
              <NavItem to="/warehouse-stock" icon="items">Warehouse stock</NavItem>
              <span className="nav-group-label">Direct Fulfilment</span>
              <NavItem to="/df/receiving" icon="truck">{receivingLabel}</NavItem>
              <NavItem to="/df/inward" icon="truck">Inward report</NavItem>
            </>
          ) : isVendor && dfView ? (
            <>
              <span className="nav-group-label">Direct Fulfilment</span>
              <NavItem to="/df" icon="home" end>Overview</NavItem>
              <NavItem to="/df/centralised" icon="po">Centralised Orders</NavItem>
              <NavItem to="/df/inward" icon="truck">Inward report</NavItem>
              <NavItem to="/df/manifest" icon="send">Self-Shipped Orders</NavItem>
              <NavItem to="/df/invoices" icon="invoice">Invoices</NavItem>
              <NavItem to="/df/returns" icon="outward">Return</NavItem>
              <NavItem to="/df/payments" icon="payments">Payments</NavItem>
            </>
          ) : user?.role === 'ACCOUNTS' && dfView ? (
            <>
              <span className="nav-group-label">Accounts</span>
              <NavItem to="/df/invoices" icon="invoice">Invoices</NavItem>
              <NavItem to="/df/returns" icon="outward">Return</NavItem>
              <NavItem to="/df/payments" icon="payments">Finance</NavItem>
            </>
          ) : user?.role === 'ACCOUNTS' ? (
            <>
              <span className="nav-group-label">Accounts</span>
              <NavItem to="/payments" icon="payments">Finance</NavItem>
              <NavItem to="/purchase-orders" icon="po">Purchase Orders</NavItem>
            </>
          ) : isStaff && dfView ? (
            <>
              <span className="nav-group-label">Direct Fulfilment</span>
              <NavItem to="/df" icon="home" end>DF overview</NavItem>
              <NavItem to="/df/centralised" icon="po">Centralised Orders</NavItem>
              {user?.role === 'ADMIN' && <NavItem to="/df/receiving" icon="truck">{receivingLabel}</NavItem>}
              <NavItem to="/df/inward" icon="truck">Inward report</NavItem>
              <NavItem to="/df/manifest" icon="send">Self-Shipped Orders</NavItem>
              <NavItem to="/df/invoices" icon="invoice">Invoices</NavItem>
              <NavItem to="/df/returns" icon="outward">Return</NavItem>
              <NavItem to="/df/payments" icon="payments">Finance</NavItem>
              {sharedNav.map((item, i) => (
                <Fragment key={item.key}>
                  {item.group !== sharedNav[i - 1]?.group && <span className="nav-group-label">{item.group}</span>}
                  <NavItem to={item.to} icon={item.icon}>{item.label}</NavItem>
                </Fragment>
              ))}
            </>
          ) : user?.role === 'VENDOR' ? (
            <>
              <span className="nav-group-label">Workspace</span>
              <NavItem to="/" icon="home" end>Overview</NavItem>
              {ppoEnabled && <NavItem to="/pre-purchase-orders" icon="ppo">{unread ? `Pre Purchase Orders (${unread})` : 'Pre Purchase Orders'}</NavItem>}
              <NavItem to="/purchase-orders" icon="po">Purchase Orders</NavItem>
              <NavItem to="/dispatches" icon="truck">Dispatches</NavItem>
              <NavItem to="/grn-shortages" icon="shortage">GRN shortages</NavItem>
              <NavItem to="/payments" icon="payments">Payments</NavItem>
              <NavItem to="/stock" icon="items">My stock</NavItem>
            </>
          ) : (
            // an admin may hide pages they do not use (Settings > Sidebar); a group label goes when all its pages do
            staffNav.map((item, i) => (
              <Fragment key={item.key}>
                {item.group !== staffNav[i - 1]?.group && <span className="nav-group-label">{item.group}</span>}
                <NavItem to={item.to} icon={item.icon} end={item.to === '/'}>{item.key === 'pre-purchase-orders' && unread ? `${item.label} (${unread})` : item.label}</NavItem>
              </Fragment>
            ))
          )}
          <div className="nav-settings">
            <NavItem to="/settings" icon="settings">Settings</NavItem>
          </div>
        </nav>
        <div className="sidebar-foot">
          <span className="account-avatar" aria-hidden="true">{user?.name?.trim().charAt(0).toUpperCase() || 'U'}</span>
          <div className="who">
            <strong>{user?.name}</strong>
            <span>{user ? ROLE_LABELS[user.role] : ''}</span>
          </div>
          <button className="link-btn" onClick={logout} title="Sign out" aria-label="Sign out">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></svg>
          </button>
        </div>
      </aside>
      <div className="workspace">
        <div className="workspace-topbar">
          <div className="breadcrumb"><span>Workspace</span><span className="breadcrumb-divider">/</span><strong>{pageName}</strong></div>
          <div className="topbar-right"><span className="topbar-user">{user?.name}</span>{showViewSwitch && <ViewSwitch view={view} onChange={changeView} />}<ThemeToggle /></div>
        </div>
        <main className="main" ref={main}><Outlet /></main>
      </div>
      {viewLoading && createPortal(
        <div className={viewLoadingLeaving ? 'view-loading is-leaving' : 'view-loading'} role="status" aria-live="polite">
          <div className="startup-content">
            <img className="startup-mark startup-mark-light" src="/startup-logo.png" alt="DA AFK" />
            <img className="startup-mark startup-mark-dark" src="/da-afk-logo.png" alt="DA AFK" />
            <p>{viewLoading === 'DF' ? (isStaff && onFinance ? 'Opening DF payments' : 'Opening Direct Fulfilment') : (isStaff && onFinance ? 'Opening PO finance' : 'Opening your PO workspace')}</p>
            <div className="startup-track" aria-hidden="true"><span></span></div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
