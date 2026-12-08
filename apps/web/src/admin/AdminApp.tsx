import { useEffect, useState, type FormEvent } from 'react';
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { IS_DEMO } from '../api';
import { Field } from '../components/Field';
import { Logo } from '../components/Logo';
import '../styles/admin.css';
import { adminApi, ApiError, setUnauthorizedHandler } from './api';
import { CategoriesPage } from './Categories';
import { CourierHistoryPage } from './CourierHistory';
import { CouriersPage } from './Couriers';
import { DeliveryPricesPage } from './DeliveryPrices';
import { CustomOrdersPage } from './CustomOrders';
import { NewsFormPage, NewsPage } from './News';
import { OrderPage, OrdersPage } from './Orders';
import { OrderStatsPage } from './OrderStats';
import { ProductFormPage } from './ProductForm';
import { ProductsPage } from './Products';
import { PromoCodesPage } from './PromoCodes';
import { ResetPassword } from './ResetPassword';
import { SettingsPage } from './SettingsPage';
import { telegramInitData, telegramReady } from '../lib/telegram';
import { errorText } from './shared';
import { TodayPage } from './Today';
import { WarehousePage } from './Warehouse';

type AuthState = 'checking' | 'in' | 'out' | 'off' | 'error';

// Absolute paths: the bar sits outside the nested <Routes>, where relative links
// would resolve against whatever admin page is open.
// The longest labels carry a soft hyphen (\u00AD): on a phone, where nine tabs share the
// width, they break into two lines (Промо-/коды); anywhere wider they stay whole.
const TABS = [
  { to: '/admin', label: 'Сегод­ня', end: true },
  { to: '/admin/orders', label: 'Зака­зы', end: false },
  { to: '/admin/recipes', label: 'Рецеп­ты', end: false },
  { to: '/admin/couriers', label: 'Курь\u00ADеры', end: false },
  { to: '/admin/products', label: 'Това­ры', end: false },
  { to: '/admin/warehouse', label: 'Склад', end: false },
  { to: '/admin/promo-codes', label: 'Промо\u00ADкоды', end: false },
  { to: '/admin/news', label: 'Ново\u00ADсти', end: false },
  { to: '/admin/settings', label: 'На\u00ADстрой\u00ADки', end: false },
];

function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await adminApi.login(password);
      onSignedIn();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="adm-login panel" onSubmit={submit}>
      <Logo className="adm-login__logo" />
      <h1>Вход для владельца</h1>
      <Field
        label="Пароль"
        type="password"
        value={password}
        onChange={setPassword}
        autoComplete="current-password"
        autoFocus
        required
      />
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn--primary btn--block btn--lg" disabled={busy}>
        {busy ? 'Проверяем…' : 'Войти'}
      </button>
      <p className="adm-login__note">
        Забыли пароль? Отправьте <b>/password</b> боту магазина в Telegram: он пришлёт ссылку, по которой можно
        задать новый.
      </p>
    </form>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="adm-login panel">
      <h1>{title}</h1>
      {children}
      <Link to="/" className="more-link">
        ← На сайт
      </Link>
    </div>
  );
}

export default function AdminApp() {
  const [auth, setAuth] = useState<AuthState>('checking');
  const { pathname } = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    document.title = 'Админ — Алёша Пельменыч';
    // Keep the panel out of search results.
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex, nofollow';
    document.head.append(robots);
    return () => robots.remove();
  }, []);

  useEffect(() => {
    if (IS_DEMO) return;
    telegramReady();
    setUnauthorizedHandler(() => setAuth('out'));
    adminApi
      .me()
      .then(() => setAuth('in'))
      .catch((reason: unknown) => {
        if (reason instanceof ApiError && reason.status === 401) {
          // Opened inside Telegram from the owner's own chat with the shop's bot: no password needed.
          if (telegramInitData) {
            adminApi
              .telegramLogin(telegramInitData)
              .then(() => setAuth('in'))
              .catch(() => setAuth('out'));
          } else setAuth('out');
        }
        else if (reason instanceof ApiError && reason.status === 503) setAuth('off');
        else setAuth('error');
      });
    return () => setUnauthorizedHandler(null);
  }, []);

  if (IS_DEMO) {
    return (
      <div className="adm adm--center">
        <Notice title="Админ-панель">
          <p>В демо-версии сайта админ-панели нет: она работает только вместе с сервером.</p>
        </Notice>
      </div>
    );
  }

  // The link from the bot for a forgotten password: it must open whether or not anyone is signed in.
  if (pathname === '/admin/reset') {
    return (
      <div className="adm adm--center">
        <ResetPassword
          onDone={() => {
            // Whoever was signed in here no longer is: the old password's sessions are void.
            setAuth((state) => (state === 'in' ? 'out' : state));
            navigate('/admin', { replace: true });
          }}
        />
      </div>
    );
  }

  if (auth !== 'in') {
    return (
      <div className="adm adm--center">
        {auth === 'checking' && <p className="adm-muted">Загружаем…</p>}
        {auth === 'out' && <Login onSignedIn={() => setAuth('in')} />}
        {auth === 'off' && (
          <Notice title="Админ-панель выключена">
            <p>
              На сервере не задан пароль. Задайте его командой <code>npm run admin:password</code> и перезапустите
              сервер.
            </p>
          </Notice>
        )}
        {auth === 'error' && (
          <Notice title="Нет связи с сервером">
            <p>Проверьте интернет и обновите страницу.</p>
          </Notice>
        )}
      </div>
    );
  }

  async function signOut() {
    await adminApi.logout().catch(() => undefined);
    setAuth('out');
  }

  return (
    <div className="adm">
      <header className="adm-bar">
        <Link to="/admin" className="adm-bar__brand">
          <Logo className="adm-bar__logo" />
          <span>Админ</span>
        </Link>
        <nav className="adm-tabs" aria-label="Разделы">
          {TABS.map((tab) => (
            <NavLink key={tab.to} to={tab.to} end={tab.end} className="adm-tabs__link">
              {tab.label}
            </NavLink>
          ))}
        </nav>
        <div className="adm-bar__actions">
          <button type="button" className="adm-bar__out" onClick={signOut}>
            Выйти
          </button>
        </div>
      </header>

      <main className="adm-main">
        <Routes>
          <Route index element={<TodayPage />} />
          <Route path="orders" element={<OrdersPage />} />
          <Route path="orders/stats" element={<OrderStatsPage />} />
          <Route path="orders/:id" element={<OrderPage />} />
          <Route path="recipes" element={<CustomOrdersPage />} />
          <Route path="couriers" element={<CouriersPage />} />
          <Route path="couriers/prices" element={<DeliveryPricesPage />} />
          <Route path="couriers/:id" element={<CourierHistoryPage />} />
          <Route path="products" element={<ProductsPage />} />
          <Route path="products/categories" element={<CategoriesPage />} />
          <Route path="products/new" element={<ProductFormPage />} />
          <Route path="products/:id" element={<ProductFormPage />} />
          <Route path="warehouse" element={<WarehousePage />} />
          <Route path="promo-codes" element={<PromoCodesPage />} />
          <Route path="news" element={<NewsPage />} />
          <Route path="news/new" element={<NewsFormPage />} />
          <Route path="news/:id" element={<NewsFormPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route
            path="*"
            element={
              <p>
                Такой страницы нет. <Link to="/admin">На главную админки</Link>
              </p>
            }
          />
        </Routes>
      </main>
    </div>
  );
}
