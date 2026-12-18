import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, FileUp, ImagePlus, LoaderCircle, LockKeyhole, Plus, Save, X } from 'lucide-react';
import { saveAdminChannel } from '../lib/admin';
import type { ClientChannel, StreamFormat } from '../lib/channels';

type ChannelManagerModalProps = {
  channel?: ClientChannel;
  onClose: () => void;
  onSaved: (channel: ClientChannel, mode: 'add' | 'edit') => void;
};

export function ChannelManagerModal({ channel, onClose, onSaved }: ChannelManagerModalProps) {
  const editing = Boolean(channel);
  const [name, setName] = useState(channel?.name ?? '');
  const [url, setUrl] = useState('');
  const [category, setCategory] = useState(channel?.category ?? '');
  const [country, setCountry] = useState(channel?.country ?? '');
  const [format, setFormat] = useState<StreamFormat | ''>(channel?.format ?? '');
  const [icon, setIcon] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(channel?.iconUrl ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const objectUrlRef = useRef<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    window.setTimeout(() => nameRef.current?.focus(), 60);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [busy, onClose]);

  useEffect(() => () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
  }, []);

  const chooseIcon = (file?: File) => {
    setError('');
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setError('Icon must be no larger than 2 MB.');
      return;
    }
    if (!/\.(png|jpe?g|webp|svg)$/i.test(file.name)) {
      setError('Choose a PNG, JPG, WebP, or SVG image.');
      return;
    }
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const objectUrl = URL.createObjectURL(file);
    objectUrlRef.current = objectUrl;
    setIcon(file);
    setPreview(objectUrl);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    if (!name.trim()) {
      setError('Channel name is required.');
      nameRef.current?.focus();
      return;
    }
    if (!editing && !url.trim()) {
      setError('Stream URL is required when adding a channel.');
      return;
    }
    if (url.trim()) {
      try {
        const parsed = new URL(url.trim());
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Invalid');
      } catch {
        setError('Enter a valid HTTP(S) stream URL without embedded credentials.');
        return;
      }
    }
    const form = new FormData();
    form.set('name', name.trim());
    form.set('url', url.trim());
    form.set('category', category.trim());
    form.set('country', country.trim());
    form.set('format', format);
    if (icon) form.set('icon', icon);
    setBusy(true);
    try {
      const saved = await saveAdminChannel(form, channel);
      onSaved(saved, editing ? 'edit' : 'add');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The channel could not be saved.');
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section className="modal channel-manager-modal" role="dialog" aria-modal="true" aria-labelledby="channel-manager-title">
        <div className="modal__header">
          <div className="modal__heading-icon">{editing ? <ImagePlus size={21} /> : <Plus size={21} />}</div>
          <div className="modal__heading-copy">
            <h2 id="channel-manager-title">{editing ? 'Edit channel' : 'Add a channel'}</h2>
            <p>{editing ? 'Update details or upload a new icon.' : 'Add a stream and an optional channel icon.'}</p>
          </div>
          <button className="modal__close icon-button" type="button" onClick={onClose} disabled={busy} aria-label="Close"><X size={19} /></button>
        </div>
        <form onSubmit={submit} noValidate>
          <div className="modal__body">
            <label className="form-field">
              <span>Channel name <b>*</b></span>
              <input ref={nameRef} value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder="e.g. News Channel 1" autoComplete="off" />
            </label>
            <label className="form-field">
              <span>Stream URL {!editing && <b>*</b>}</span>
              <input type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder={editing ? 'Leave blank to keep the current private URL' : 'https://example.com/live/stream.ts'} inputMode="url" autoComplete="off" spellCheck={false} />
              <small>{editing ? 'The existing URL is never sent to this form. Enter a new URL only if you want to replace it.' : 'MPEG-TS, HLS, and direct video links are supported through the Node server.'}</small>
            </label>
            {url.trim().toLowerCase().startsWith('http://') && window.location.protocol === 'https:' && <div className="inline-warning inline-warning--ready"><LockKeyhole size={15} />The server will fetch this HTTP link same-origin to avoid browser mixed-content blocking.</div>}
            <div className="form-grid">
              <label className="form-field">
                <span>Category <em>optional</em></span>
                <input value={category} maxLength={60} onChange={(event) => setCategory(event.target.value)} placeholder="e.g. News" autoComplete="off" />
              </label>
              <label className="form-field">
                <span>Country <em>optional</em></span>
                <input value={country} maxLength={60} onChange={(event) => setCountry(event.target.value)} placeholder="e.g. Albania" autoComplete="off" />
              </label>
            </div>
            <label className="form-field">
              <span>Stream format</span>
              <select value={format} onChange={(event) => setFormat(event.target.value as StreamFormat | '')}>
                <option value="">Auto detect from URL</option>
                <option value="MPEG-TS">MPEG-TS</option>
                <option value="HLS">HLS (.m3u8)</option>
                <option value="Video">Direct video</option>
              </select>
            </label>
            <div className="form-field">
              <span>Channel icon <em>optional</em></span>
              <input ref={fileRef} className="visually-hidden" type="file" accept=".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml" onChange={(event) => chooseIcon(event.target.files?.[0])} />
              <button className="icon-upload" type="button" onClick={() => fileRef.current?.click()}>
                <span className="icon-upload__preview">{preview ? <img src={preview} alt="Channel icon preview" /> : <ImagePlus size={25} />}</span>
                <span className="icon-upload__copy"><strong>{icon ? icon.name : editing && preview ? 'Replace current icon' : 'Upload a channel icon'}</strong><small>PNG, JPG, WebP or SVG · up to 2 MB · converted to PNG</small></span>
                <FileUp size={18} />
              </button>
            </div>
            {error && <div className="form-error" role="alert"><AlertCircle size={15} />{error}</div>}
          </div>
          <div className="modal__footer">
            <span className="modal-privacy"><LockKeyhole size={13} /> URL stored privately in Supabase</span>
            <div className="modal__footer-actions">
              <button className="button button--ghost" type="button" onClick={onClose} disabled={busy}>Cancel</button>
              <button className="button button--primary" type="submit" disabled={busy}>{busy ? <LoaderCircle className="spin" size={16} /> : editing ? <Save size={16} /> : <Plus size={16} />}{busy ? 'Saving…' : editing ? 'Save changes' : 'Add channel'}</button>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}
