import { useEffect, useMemo, useState, type RefObject } from 'react';
import { ChevronDown, ChevronRight, LockKeyhole, Pencil, Plus, Search, SlidersHorizontal, Trash2, Volume2, X } from 'lucide-react';
import type { ClientChannel } from '../lib/channels';

type SidebarProps = {
  channels: ClientChannel[];
  selectedId: string | null;
  query: string;
  onQueryChange: (value: string) => void;
  category: string;
  onCategoryChange: (value: string) => void;
  onSelect: (channel: ClientChannel) => void;
  isOpen: boolean;
  onClose: () => void;
  searchRef: RefObject<HTMLInputElement | null>;
  loading: boolean;
  isAdmin?: boolean;
  onAdd?: () => void;
  onEdit?: (channel: ClientChannel) => void;
  onDelete?: (channel: ClientChannel) => void;
};

export function ChannelAvatar({ channel, large = false }: { channel: ClientChannel; large?: boolean }) {
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [channel.iconUrl]);
  const words = channel.name.trim().split(/\s+/).filter(Boolean);
  const initials = words.length > 1 ? `${words[0][0]}${words[1][0]}` : (words[0] || 'TV').slice(0, 2);
  const hash = [...channel.name].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return (
    <span className={`channel-avatar ${large ? 'channel-avatar--large' : ''} avatar--tone-${hash % 5} ${channel.iconUrl && !imageFailed ? 'channel-avatar--image' : ''}`} aria-hidden="true">
      {channel.iconUrl && !imageFailed ? <img src={channel.iconUrl} alt="" onError={() => setImageFailed(true)} /> : initials.toUpperCase()}
    </span>
  );
}

export function ChannelSidebar({
  channels,
  selectedId,
  query,
  onQueryChange,
  category,
  onCategoryChange,
  onSelect,
  isOpen,
  onClose,
  searchRef,
  loading,
  isAdmin = false,
  onAdd,
  onEdit,
  onDelete,
}: SidebarProps) {
  const categories = useMemo(() => {
    const values = channels.map((channel) => channel.category.trim()).filter(Boolean);
    return [...new Map(values.map((item) => [item.toLowerCase(), item])).values()].sort((a, b) => a.localeCompare(b));
  }, [channels]);
  const effectiveCategory = category === 'all' ? 'all' : categories.find((item) => item.toLowerCase() === category.toLowerCase()) ?? 'all';
  const visible = channels.filter((channel) => {
    const search = query.trim().toLowerCase();
    const matchesQuery = !search || [channel.name, channel.category, channel.country].some((part) => part.toLowerCase().includes(search));
    return matchesQuery && (effectiveCategory === 'all' || channel.category.toLowerCase() === effectiveCategory.toLowerCase());
  });
  const hasFilters = Boolean(query.trim()) || effectiveCategory !== 'all';

  return (
    <aside className={`sidebar ${isOpen ? 'sidebar--open' : ''}`} aria-label="Channel lineup" id="channel-sidebar">
      <div className="sidebar__mobile-head">
        <span>Channel lineup</span>
        <button className="icon-button sidebar__close" type="button" onClick={onClose} aria-label="Close channel lineup"><X size={19} /></button>
      </div>
      <div className="sidebar__inner">
        <div className="sidebar__topline"><span className="eyebrow">{isAdmin ? 'ADMIN LINEUP' : 'CLIENT LINEUP'}</span><span className="section-count">{String(channels.length).padStart(2, '0')}</span></div>
        <label className="search-field">
          <Search size={16} aria-hidden="true" />
          <input ref={searchRef} value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder="Search channels" aria-label="Search channels" />
          {query ? <button type="button" onClick={() => onQueryChange('')} className="search-clear" aria-label="Clear search"><X size={13} /></button> : <span className="key-hint">/</span>}
        </label>
        <div className="filter-field">
          <SlidersHorizontal size={15} />
          <select value={effectiveCategory} onChange={(event) => onCategoryChange(event.target.value)} aria-label="Filter channels by category">
            <option value="all">All categories</option>
            {categories.map((item) => <option key={item.toLowerCase()} value={item}>{item}</option>)}
          </select>
          <ChevronDown size={14} className="filter-chevron" aria-hidden="true" />
        </div>
        {isAdmin && <button className="sidebar-add-channel" type="button" onClick={onAdd}><Plus size={15} /> Add channel with icon</button>}

        <div className="sidebar-divider" />
        <div className="sidebar-section-heading"><span>AVAILABLE CHANNELS</span><span className="section-count">{String(visible.length).padStart(2, '0')}</span></div>
        {visible.length > 0 ? (
          <div className="channel-list">
            {visible.map((channel) => {
              const selected = selectedId === channel.id;
              const details = [channel.country, channel.category, channel.format].filter(Boolean).join(' · ');
              return (
                <div className={`channel-row ${selected ? 'channel-row--active' : ''}`} key={channel.id}>
                  <button className="channel-row__main" type="button" onClick={() => onSelect(channel)} aria-label={`Watch ${channel.name}`} aria-current={selected ? 'true' : undefined}>
                    <ChannelAvatar channel={channel} />
                    <span className="channel-row__copy">
                      <span className="channel-row__name">{channel.name}</span>
                      <span className="channel-row__meta">{details}</span>
                    </span>
                    {selected ? <Volume2 size={14} className="channel-row__playing" /> : <ChevronRight size={15} className="channel-row__arrow" />}
                  </button>
                  {isAdmin && <div className="channel-row__admin">
                    <button type="button" onClick={() => onEdit?.(channel)} aria-label={`Edit ${channel.name}`} title="Edit channel or icon"><Pencil size={13} /></button>
                    <button type="button" onClick={() => onDelete?.(channel)} aria-label={`Delete ${channel.name}`} title="Delete channel"><Trash2 size={13} /></button>
                  </div>}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="sidebar-empty">
            <p>{loading ? 'Loading channels…' : channels.length ? 'No matching channels.' : 'No channels available.'}</p>
            {hasFilters && <button type="button" onClick={() => { onQueryChange(''); onCategoryChange('all'); }}>Clear filters <span>→</span></button>}
            {isAdmin && !loading && !channels.length && <button type="button" onClick={onAdd}><Plus size={13} /> Add the first channel</button>}
          </div>
        )}
      </div>
      <div className="sidebar__footer">
        <div className="local-note"><LockKeyhole size={13} /> {isAdmin ? 'Admin mode · Supabase saved' : 'Secure playback · Links hidden'}</div>
      </div>
    </aside>
  );
}
