import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  CirclePlay,
  EyeOff,
  Globe2,
  ImagePlus,
  Layers3,
  LockKeyhole,
  LogIn,
  LogOut,
  Menu,
  MonitorSmartphone,
  Plus,
  Radio,
  ShieldCheck,
  Sparkles,
  UserPlus,
  X,
} from 'lucide-react';
import { AuthModal, type AuthMode } from './components/AuthModal';
import { ChannelManagerModal } from './components/ChannelManagerModal';
import { ChannelAvatar, ChannelSidebar } from './components/ChannelSidebar';
import { Player } from './components/Player';
import { deleteAdminChannel } from './lib/admin';
import { fetchSession, logout, type AppUser } from './lib/auth';
import { fetchClientBootstrap, type ClientChannel } from './lib/channels';

type ToastMessage = { text: string; error?: boolean };

function Brand() {
  return (
    <div className="brand" aria-label="WorldStream TV">
      <span className="brand__icon"><Globe2 size={21} strokeWidth={1.8} /><span className="brand__play"><span /></span></span>
      <span className="brand__name">WorldStream<span className="brand__tv">TV</span></span>
    </div>
  );
}

function ClientGuide({ isAdmin, onAdd }: { isAdmin: boolean; onAdd: () => void }) {
  return (
    <aside className="getting-card" aria-label={isAdmin ? 'Admin guide' : 'Client guide'}>
      <div className="getting-card__eyebrow"><span><Sparkles size={14} /></span>{isAdmin ? 'ADMIN WORKSPACE' : 'CLIENT GUIDE'}</div>
      <h2>{isAdmin ? <>Your channels.<br />Under your control.</> : <>Your channels.<br />Ready to watch.</>}</h2>
      <p className="getting-card__intro">{isAdmin ? 'Manage the shared lineup and give every channel its own identity.' : 'A simple, secure way to watch the shared lineup.'}</p>
      <div className="quick-steps">
        {isAdmin ? <>
          <button type="button" className="quick-step" onClick={onAdd}><span className="quick-step__number">01</span><span className="quick-step__copy"><strong>Add a channel</strong><small>Name, stream and format</small></span><ChevronRight size={16} /></button>
          <button type="button" className="quick-step" onClick={onAdd}><span className="quick-step__number">02</span><span className="quick-step__copy"><strong>Upload an icon</strong><small>PNG, JPG, WebP or SVG</small></span><ChevronRight size={16} /></button>
          <div className="quick-step"><span className="quick-step__number">03</span><span className="quick-step__copy"><strong>Manage the list</strong><small>Edit or delete any channel</small></span><ShieldCheck size={16} /></div>
        </> : <>
          <div className="quick-step"><span className="quick-step__number">01</span><span className="quick-step__copy"><strong>Choose a channel</strong><small>Search or browse the lineup</small></span><ChevronRight size={16} /></div>
          <div className="quick-step"><span className="quick-step__number">02</span><span className="quick-step__copy"><strong>Press play</strong><small>Adjust volume or go fullscreen</small></span><ChevronRight size={16} /></div>
          <div className="quick-step"><span className="quick-step__number">03</span><span className="quick-step__copy"><strong>Need another format?</strong><small>Use Convert &amp; retry if offered</small></span><ChevronRight size={16} /></div>
        </>}
      </div>
      <details className="stream-tip">
        <summary><span className="stream-tip__icon"><ShieldCheck size={17} /></span><span><strong>{isAdmin ? 'Private by design' : 'Private by design'}</strong><small>{isAdmin ? 'Admin access, protected URLs' : 'Your lineup, without exposed links'}</small></span><ChevronDown size={15} className="stream-tip__chevron" /></summary>
        <p>{isAdmin ? 'Only your verified Admin session can change channels. Existing stream URLs are never returned to the browser.' : 'Stream URLs stay on the server. This client never displays or stores them in your browser.'}</p>
      </details>
    </aside>
  );
}

export default function App() {
  const [channels, setChannels] = useState<ClientChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadKey, setLoadKey] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectionKey, setSelectionKey] = useState(0);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [transcoderAvailable, setTranscoderAvailable] = useState(false);
  const [user, setUser] = useState<AppUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authWarning, setAuthWarning] = useState('');
  const [authModal, setAuthModal] = useState<AuthMode | null>(null);
  const [manager, setManager] = useState<{ channel?: ClientChannel } | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const isAdmin = user?.role === 'admin';

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setLoadError('');
    void fetchClientBootstrap(controller.signal).then((data) => {
      if (!active) return;
      setChannels(data.channels);
      setTranscoderAvailable(data.transcoderAvailable);
      setLoading(false);
    }).catch((error: unknown) => {
      if (!active) return;
      setLoadError(error instanceof Error ? error.message : 'The channel list could not be loaded.');
      setLoading(false);
    });
    return () => { active = false; controller.abort(); };
  }, [loadKey]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void fetchSession(controller.signal).then((account) => {
      if (active) setUser(account);
    }).catch((error: unknown) => {
      if (!active) return;
      setUser(null);
      setAuthWarning(error instanceof Error ? `${error.message} Watching remains available.` : 'Account service is unavailable. Watching remains available.');
    }).finally(() => {
      if (active) setAuthLoading(false);
    });
    return () => { active = false; controller.abort(); };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT' || target?.isContentEditable;
      if (event.key === '/' && !typing && !authModal && !manager) {
        event.preventDefault();
        if (window.innerWidth <= 880) setSidebarOpen(true);
        window.setTimeout(() => searchRef.current?.focus(), 80);
      }
      if (event.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authModal, manager]);

  const selected = useMemo(() => channels.find((channel) => channel.id === selectedId) ?? null, [channels, selectedId]);
  const selectChannel = (channel: ClientChannel) => {
    setSelectedId(channel.id);
    setSelectionKey((value) => value + 1);
    setSidebarOpen(false);
    if (window.innerWidth <= 880) document.getElementById('watch')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const openManager = (channel?: ClientChannel) => {
    if (!isAdmin) return;
    setAuthModal(null);
    setManager({ channel });
    setSidebarOpen(false);
  };
  const authenticated = (account: AppUser) => {
    setUser(account);
    setAuthWarning('');
    setAuthModal(null);
    setToast({ text: account.role === 'admin' ? 'Admin access enabled. You can now manage channels and icons.' : 'Logged in as a viewer. Watching is public; Admin controls remain disabled.' });
  };
  const signOut = async () => {
    setAuthLoading(true);
    try {
      await logout();
      setUser(null);
      setManager(null);
      setToast({ text: 'You have been logged out.' });
    } catch (error) {
      setToast({ text: error instanceof Error ? error.message : 'Logout failed.', error: true });
    } finally {
      setAuthLoading(false);
    }
  };
  const saved = (channel: ClientChannel, mode: 'add' | 'edit') => {
    setChannels((previous) => mode === 'add' ? [channel, ...previous] : previous.map((item) => item.id === channel.id ? channel : item));
    setManager(null);
    setSelectedId(channel.id);
    setSelectionKey((value) => value + 1);
    if (mode === 'add') {
      setQuery(channel.name);
      setCategory('all');
    }
    setToast({ text: mode === 'add' ? `${channel.name} was added with its private stream configuration.` : `${channel.name} was updated.` });
  };
  const remove = async (channel: ClientChannel) => {
    if (!isAdmin || deletingId || !window.confirm(`Delete “${channel.name}” from the shared channel list?`)) return;
    setDeletingId(channel.id);
    try {
      await deleteAdminChannel(channel);
      setChannels((previous) => previous.filter((item) => item.id !== channel.id));
      if (selectedId === channel.id) setSelectedId(null);
      setToast({ text: `${channel.name} was deleted.` });
    } catch (error) {
      setToast({ text: error instanceof Error ? error.message : 'The channel could not be deleted.', error: true });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar__brand-area">
          <button type="button" className="mobile-menu icon-button" onClick={() => setSidebarOpen(true)} aria-label="Open channel lineup" aria-expanded={sidebarOpen} aria-controls="channel-sidebar"><Menu size={21} /></button>
          <Brand />
        </div>
        <div className="topbar__content">
          <div className="topbar__current"><span className="topbar__current-icon"><Radio size={15} /></span> LIVE TV <span className="topbar__current-line" /></div>
          <div className="topbar__actions">
            <span className="topbar__trust"><ShieldCheck size={15} /> Free to watch</span>
            {user && <span className={`account-chip account-chip--${user.role}`} title={user.email}>{isAdmin ? <ShieldCheck size={14} /> : <Globe2 size={14} />}<span>{isAdmin ? 'Admin' : 'Viewer'}</span></span>}
            {isAdmin && <button className="button button--primary button--header-add" type="button" onClick={() => openManager()} aria-label="Add channel"><Plus size={17} /><span>Add channel</span></button>}
            {user ? <button className="button button--header-ghost" type="button" onClick={() => void signOut()} disabled={authLoading} aria-label="Log out"><LogOut size={15} /><span>Log out</span></button> : <>
              <button className="button button--header-ghost" type="button" onClick={() => setAuthModal('login')} disabled={authLoading} aria-label="Log in"><LogIn size={15} /><span>Log in</span></button>
              <button className="button button--primary button--header-add" type="button" onClick={() => setAuthModal('signup')} disabled={authLoading} aria-label="Sign up"><UserPlus size={16} /><span>Sign up</span></button>
            </>}
          </div>
        </div>
      </header>

      {sidebarOpen && <button type="button" className="sidebar-backdrop" aria-label="Close channel lineup" onClick={() => setSidebarOpen(false)} />}
      <div className="app-body">
        <ChannelSidebar channels={channels} selectedId={selectedId} query={query} onQueryChange={setQuery} category={category} onCategoryChange={setCategory} onSelect={selectChannel} isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} searchRef={searchRef} loading={loading} isAdmin={isAdmin} onAdd={() => openManager()} onEdit={openManager} onDelete={(channel) => void remove(channel)} />
        <main className="main-content" id="watch">
          <div className="main-inner">
            <div className="breadcrumb"><span>{isAdmin ? 'ADMIN' : 'WATCH'}</span><ChevronRight size={13} /><strong>{isAdmin ? 'CHANNEL MANAGEMENT' : 'CLIENT LINEUP'}</strong></div>
            <div className="page-heading">
              <div><h1>{isAdmin ? <>Channel manager<span className="heading-period">.</span></> : <>Live TV<span className="heading-period">.</span></>}</h1><p>{isAdmin ? 'Add channels, upload icons, and manage the shared lineup.' : 'Free worldwide TV, right in your browser. No account needed.'}</p></div>
              <div className="page-heading__badge"><span className="pulse-dot" />{isAdmin ? 'ADMIN ACCESS VERIFIED' : 'SECURE CLIENT ACCESS'}</div>
            </div>

            {user && <div className={`account-banner account-banner--${user.role}`}><ShieldCheck size={16} /><span><strong>{isAdmin ? 'Admin mode' : 'Viewer account'}</strong> · {user.email}{isAdmin ? ' · Changes save to the shared Supabase lineup.' : ' · Watching is public and management is disabled.'}</span></div>}
            {authWarning && <div className="storage-warning" role="status">{authWarning}</div>}
            {loadError && <div className="storage-warning" role="alert">{loadError}<button type="button" className="client-retry" onClick={() => setLoadKey((value) => value + 1)}>Retry connection</button></div>}
            <div className="content-grid">
              <div className="player-column">
                <Player channel={selected} selectionKey={selectionKey} transcoderAvailable={transcoderAvailable} lineupEmpty={!loading && channels.length === 0} />
                <div className="player-caption">
                  {selected ? <>
                    <ChannelAvatar channel={selected} large />
                    <div className="player-caption__copy"><span className="caption-kicker">NOW PLAYING</span><strong>{selected.name}</strong><small>{[selected.country, selected.category, selected.format].filter(Boolean).join(' · ')}</small></div>
                    <span className="caption-live"><span /> SECURE STREAM</span>
                  </> : <>
                    <span className="caption-icon"><CirclePlay size={21} /></span>
                    <div className="player-caption__copy"><span className="caption-kicker">{isAdmin ? 'ADMIN CHANNEL MANAGER' : 'WATCH-ONLY CLIENT'}</span><strong>{isAdmin ? 'Add a channel or choose one to preview.' : 'Your channel lineup, ready when you are.'}</strong><small>{isAdmin ? 'Use Add channel to create a stream and upload its icon.' : 'No account, editing or stream links required.'}</small></div>
                    <div className="format-chips"><span>.TS</span><span>.M3U8</span></div>
                  </>}
                </div>
              </div>
              <ClientGuide isAdmin={isAdmin} onAdd={() => openManager()} />
            </div>

            <section className="features-section" aria-label="Client benefits">
              <div className="features-heading"><div><span className="eyebrow">SIMPLE BY DESIGN</span><h2>{isAdmin ? 'Manage with confidence.' : 'Just press play.'}</h2></div><span>{isAdmin ? 'Role checks and private storage included.' : 'Everything else stays behind the scenes.'}</span></div>
              <div className="feature-grid">
                <div className="feature-card"><span className="feature-card__icon feature-card__icon--blue">{isAdmin ? <Plus size={19} /> : <MonitorSmartphone size={19} />}</span><span><strong>{isAdmin ? 'Add and edit channels' : 'Watch on any screen'}</strong><small>{isAdmin ? 'Stream, category, country and format controls.' : 'A responsive player for desktop and mobile.'}</small></span></div>
                <div className="feature-card"><span className="feature-card__icon feature-card__icon--purple">{isAdmin ? <ImagePlus size={19} /> : <Layers3 size={19} />}</span><span><strong>{isAdmin ? 'Upload channel icons' : 'Your channel lineup'}</strong><small>{isAdmin ? 'Validated images, normalized and stored privately.' : 'Search and filter channels with ease.'}</small></span></div>
                <div className="feature-card"><span className="feature-card__icon feature-card__icon--teal">{isAdmin ? <LockKeyhole size={19} /> : <EyeOff size={19} />}</span><span><strong>{isAdmin ? 'Admin-only changes' : 'Links stay private'}</strong><small>{isAdmin ? 'HTTP-only sessions and server-verified roles.' : 'URLs are stored and proxied only on the server.'}</small></span></div>
              </div>
            </section>
            <footer className="main-footer"><span><span className="footer-dot" /> WORLDSTREAM TV</span><span>Channel availability is managed by the provider.</span></footer>
          </div>
        </main>
      </div>

      {authModal && <AuthModal key={authModal} initialMode={authModal} onClose={() => setAuthModal(null)} onAuthenticated={authenticated} />}
      {manager && <ChannelManagerModal key={manager.channel?.id ?? 'new'} channel={manager.channel} onClose={() => setManager(null)} onSaved={saved} />}
      {toast && <div className={`toast ${toast.error ? 'toast--error' : ''}`} role={toast.error ? 'alert' : 'status'}><span className="toast__check">{toast.error ? <AlertCircle size={15} /> : <Check size={15} />}</span><span>{toast.text}</span><button className="toast__close" type="button" aria-label="Dismiss notification" onClick={() => setToast(null)}><X size={15} /></button></div>}
      {deletingId && <div className="deleting-indicator" role="status">Deleting channel…</div>}
    </div>
  );
}
