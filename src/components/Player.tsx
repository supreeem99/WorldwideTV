import { useEffect, useRef, useState, type CSSProperties } from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import {
  AlertTriangle,
  AudioLines,
  Globe2,
  LoaderCircle,
  Maximize,
  Minimize,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Tv2,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { clientPlaybackUrl, type ClientChannel } from '../lib/channels';

type PlayerProps = {
  channel: ClientChannel | null;
  selectionKey: number;
  transcoderAvailable: boolean;
  lineupEmpty: boolean;
};

type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

const GENERIC_ERROR = 'This channel is temporarily unavailable. Check your connection and try again.';

export function Player({ channel, selectionKey, transcoderAvailable, lineupEmpty }: PlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<PlaybackStatus>('idle');
  const [errorDetail, setErrorDetail] = useState('');
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(0.72);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [transcodeChannelId, setTranscodeChannelId] = useState<string | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    video.muted = muted;
  }, [volume, muted]);

  useEffect(() => {
    const onFullscreenChange = () => setFullscreen(document.fullscreenElement === frameRef.current);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (!channel) {
      setStatus('idle');
      setPlaying(false);
      setErrorDetail('');
      return;
    }

    const compatibility = transcoderAvailable && transcodeChannelId === channel.id;
    const playbackUrl = clientPlaybackUrl(channel.id, compatibility);
    let active = true;
    let failed = false;
    let watchdog: number | undefined;
    let hlsPlayer: Hls | null = null;
    let tsPlayer: ReturnType<typeof mpegts.createPlayer> | null = null;
    let recoveredMediaError = false;

    setStatus('loading');
    setPlaying(false);
    setErrorDetail('');

    const stopWatchdog = () => {
      if (watchdog !== undefined) window.clearTimeout(watchdog);
      watchdog = undefined;
    };
    const destroyPlayers = () => {
      if (hlsPlayer) {
        const player = hlsPlayer;
        hlsPlayer = null;
        try { player.destroy(); } catch { /* already destroyed */ }
      }
      if (tsPlayer) {
        const player = tsPlayer;
        tsPlayer = null;
        try { player.destroy(); } catch { /* already destroyed */ }
      }
    };
    const fail = (message = compatibility ? 'Compatibility mode could not convert this channel. Try again or return to the original stream.' : GENERIC_ERROR) => {
      if (!active || failed) return;
      failed = true;
      stopWatchdog();
      setErrorDetail(message);
      setStatus('error');
      setPlaying(false);
      destroyPlayers();
      video.pause();
    };
    const startWatchdog = () => {
      stopWatchdog();
      watchdog = window.setTimeout(() => fail(compatibility
        ? 'Compatibility conversion took too long. Stop other converted channels and try again.'
        : 'The channel took too long to respond. It may be offline or your connection may be blocking it.'), compatibility ? 45000 : 22000);
    };
    const attemptPlay = () => {
      if (!active || failed) return;
      const promise = video.play();
      if (promise) void promise.catch((error: unknown) => {
        if (!active || failed) return;
        const errorName = error instanceof Error ? error.name : '';
        if (errorName === 'NotAllowedError') {
          stopWatchdog();
          setPlaying(false);
          setStatus('paused');
        } else if (errorName !== 'AbortError') {
          fail(errorName === 'NotSupportedError'
            ? 'This browser cannot decode the channel. Try compatibility mode or a current Chrome/Edge browser.'
            : `Browser playback could not start (${errorName || 'unknown error'}). Try the channel again.`);
        }
      });
    };

    const onPlaying = () => {
      if (!active || failed) return;
      stopWatchdog();
      setPlaying(true);
      setStatus('playing');
    };
    const onPlay = () => {
      if (!active || failed) return;
      setPlaying(true);
    };
    const onPause = () => {
      if (!active || failed) return;
      setPlaying(false);
      setStatus('paused');
      stopWatchdog();
    };
    const onWaiting = () => {
      if (!active || failed || video.paused) return;
      setStatus('loading');
      startWatchdog();
    };
    const onCanPlay = () => {
      if (!active || failed) return;
      stopWatchdog();
      setStatus(video.paused ? 'paused' : 'playing');
    };
    const onMediaError = () => {
      if (!active || failed || video.error?.code === 1) return;
      const code = video.error?.code;
      if (code === 2) fail('The browser reported a network failure while reading this channel. Please retry.');
      else if (code === 3) fail('The browser could not decode this channel. Try compatibility mode for H.264/AAC playback.');
      else if (code === 4) fail('This media format is not supported by your browser. Try compatibility mode or another browser.');
      else fail();
    };

    video.addEventListener('playing', onPlaying);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('error', onMediaError);
    startWatchdog();

    try {
      const type = compatibility ? 'MPEG-TS' : channel.format;
      if (type === 'HLS') {
        if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = playbackUrl;
          video.load();
          attemptPlay();
        } else if (Hls.isSupported()) {
          hlsPlayer = new Hls({ enableWorker: false, lowLatencyMode: true, backBufferLength: 30 });
          const player = hlsPlayer;
          player.on(Hls.Events.MANIFEST_PARSED, () => attemptPlay());
          player.on(Hls.Events.ERROR, (_event, data) => {
            if (!active || failed || !data.fatal) return;
            const detail = data.details || 'unknown detail';
            const httpStatus = data.response?.code;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              fail(httpStatus
                ? `The channel returned HTTP ${httpStatus} while loading (${detail}). The link may be expired or restricted.`
                : `Channel network error (${detail}). A playlist, segment or key could not be loaded.`);
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              if (!recoveredMediaError) {
                recoveredMediaError = true;
                startWatchdog();
                player.recoverMediaError();
              } else {
                fail(`The browser could not decode this channel (${detail}). Try compatibility mode.`);
              }
            } else {
              fail(`Channel playback error (${detail}). Please retry or try another browser.`);
            }
          });
          player.loadSource(playbackUrl);
          player.attachMedia(video);
        } else {
          fail('This browser does not support HLS playback. Try a current Chrome, Edge, Firefox or Safari browser.');
        }
      } else if (type === 'Video') {
        video.src = playbackUrl;
        video.load();
        attemptPlay();
      } else if (mpegts.isSupported()) {
        tsPlayer = mpegts.createPlayer(
          { type: 'mpegts', isLive: true, url: playbackUrl, cors: true },
          { enableWorker: false, enableWorkerForMSE: false, autoCleanupSourceBuffer: true },
        );
        tsPlayer.on(mpegts.Events.ERROR, (errorType: string, errorDetail: string, errorInfo: unknown) => {
          const detail = errorDetail || 'unknown detail';
          const code = typeof errorInfo === 'object' && errorInfo !== null && 'code' in errorInfo && typeof errorInfo.code === 'number' ? errorInfo.code : null;
          if (errorType === mpegts.ErrorTypes.NETWORK_ERROR) {
            fail(code && code > 0
              ? `The channel returned HTTP ${code} (${detail}). The link may be expired, offline or restricted.`
              : `Channel network error (${detail}). Playable data could not be loaded.`);
          } else if (errorType === mpegts.ErrorTypes.MEDIA_ERROR) {
            fail(`Channel decode/demux error (${detail}). Try compatibility mode for H.264/AAC playback.`);
          } else {
            fail(`Channel player error (${detail}). Please retry.`);
          }
        });
        tsPlayer.attachMediaElement(video);
        tsPlayer.load();
        attemptPlay();
      } else {
        fail('This browser does not support MPEG-TS playback. Try compatibility mode or a current desktop browser.');
      }
    } catch (error) {
      const name = error instanceof Error ? error.name : 'unknown error';
      fail(`The player could not initialize (${name}). Please retry the channel.`);
    }

    return () => {
      active = false;
      stopWatchdog();
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('error', onMediaError);
      destroyPlayers();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [channel?.id, channel?.format, selectionKey, retryKey, transcoderAvailable, transcodeChannelId]);

  const togglePlayback = () => {
    if (!channel) return;
    if (status === 'error') {
      setRetryKey((value) => value + 1);
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => {
        setPlaying(false);
        setStatus('paused');
      });
    } else {
      video.pause();
    }
  };

  const toggleFullscreen = async () => {
    const frame = frameRef.current;
    if (!frame || !channel) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (frame.requestFullscreen) await frame.requestFullscreen();
      else (videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.();
    } catch {
      (videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.();
    }
  };

  const retryWithCompatibility = () => {
    if (!channel) return;
    setTranscodeChannelId(channel.id);
    setRetryKey((value) => value + 1);
  };
  const useOriginalStream = () => {
    setTranscodeChannelId(null);
    setRetryKey((value) => value + 1);
  };
  const compatibilityMode = Boolean(channel && transcoderAvailable && transcodeChannelId === channel.id);
  const statusText = !channel
    ? 'NO CHANNEL SELECTED'
    : status === 'playing'
      ? 'NOW PLAYING'
      : status === 'loading'
        ? compatibilityMode ? 'CONVERTING STREAM' : 'CONNECTING'
        : status === 'error' ? 'STREAM UNAVAILABLE' : 'PAUSED';
  const volumeStyle = { '--volume': `${(muted ? 0 : volume) * 100}%` } as CSSProperties;

  return (
    <section className="player-section" aria-label="Live TV player">
      <div className="section-topline">
        <div className="section-title"><span className="section-title__icon"><Tv2 size={15} /></span> YOUR PLAYER</div>
        <div className={`player-status player-status--${status}`}><span /> {statusText}</div>
      </div>
      <div className={`player-card ${channel ? 'player-card--active' : 'player-card--empty'} player-card--${status}`} ref={frameRef}>
        <div className="video-stage">
          <video ref={videoRef} className="video-element" playsInline preload="auto" aria-label={channel ? `${channel.name} video stream` : 'Live stream video'} />
          {!channel ? (
            <>
              <div className="stage-corner stage-corner--left"><Radio size={13} /> LIVE TV PLAYER</div>
              <div className="stage-corner stage-corner--right"><Globe2 size={13} /> CLIENT ACCESS</div>
              <div className="welcome-content">
                <div className="welcome-icon"><span><Tv2 size={27} strokeWidth={1.6} /></span></div>
                <h2>{lineupEmpty ? 'No channels available.' : 'Choose your next channel.'}</h2>
                <p>{lineupEmpty ? 'The channel lineup is currently empty.' : 'Select a channel from the lineup to start watching.'}</p>
              </div>
              <div className="stage-bottom-mark">SECURE CLIENT PLAYBACK</div>
            </>
          ) : (
            <>
              <div className="stream-topline"><span className="live-badge"><span /> LIVE</span><span className="stream-topline__name">{channel.name}</span></div>
              {status === 'loading' && (
                <div className="video-overlay" role="status">
                  <LoaderCircle className="spin video-overlay__spinner" size={32} />
                  <strong>{compatibilityMode ? 'Converting to H.264 + AAC…' : `Connecting to ${channel.name}`}</strong>
                  <p>{compatibilityMode ? 'Creating a clean browser-compatible live stream…' : 'Loading through the private client server…'}</p>
                </div>
              )}
              {status === 'paused' && <div className="video-overlay video-overlay--paused"><button type="button" className="overlay-play" aria-label="Play stream" onClick={togglePlayback}><Play size={23} fill="currentColor" /></button><strong>Ready to play</strong><p>Press play to start watching.</p></div>}
              {status === 'error' && (
                <div className="video-overlay video-overlay--error" role="alert">
                  <span className="error-icon"><AlertTriangle size={23} /></span>
                  <strong>Stream unavailable</strong>
                  <p>{errorDetail}</p>
                  <div className="error-actions">
                    <button className="button button--outline retry-button" type="button" onClick={() => setRetryKey((value) => value + 1)}><RotateCcw size={14} /> Try again</button>
                    {!compatibilityMode && transcoderAvailable && <button className="button button--primary compatibility-button" type="button" onClick={retryWithCompatibility}><AudioLines size={14} /> Convert &amp; retry</button>}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
        <div className="player-controls">
          <button type="button" className="control-button" disabled={!channel} aria-label={status === 'error' ? 'Retry stream' : playing ? 'Pause' : 'Play'} title={status === 'error' ? 'Retry stream' : playing ? 'Pause' : 'Play'} onClick={togglePlayback}>
            {status === 'error' ? <RotateCcw size={17} /> : playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
          </button>
          <div className="volume-control">
            <button type="button" className="control-button control-button--volume" disabled={!channel} onClick={() => { if (muted || volume === 0) { if (volume === 0) setVolume(0.72); setMuted(false); } else setMuted(true); }} aria-label={muted || volume === 0 ? 'Unmute' : 'Mute'} title={muted || volume === 0 ? 'Unmute' : 'Mute'}>
              {muted || volume === 0 ? <VolumeX size={18} /> : volume < 0.5 ? <Volume1 size={18} /> : <Volume2 size={18} />}
            </button>
            <input type="range" min="0" max="1" step="0.01" value={muted ? 0 : volume} disabled={!channel} style={volumeStyle} aria-label="Volume" onChange={(event) => { const value = Number(event.target.value); setVolume(value); setMuted(value === 0); }} />
          </div>
          <span className="controls-divider" />
          <div className="controls-live"><span className={channel && status === 'playing' ? 'controls-live__dot is-live' : 'controls-live__dot'} />{channel ? 'LIVE' : 'READY TO STREAM'}</div>
          <div className="controls-spacer" />
          {channel && (compatibilityMode ? (
            <button type="button" className="format-label format-label--proxy compatibility-toggle" onClick={useOriginalStream} title="Compatibility mode is on. Click to return to the original stream.">MPEG-TS · AAC</button>
          ) : <span className="format-label">{channel.format}</span>)}
          <button type="button" className="control-button" disabled={!channel} onClick={() => void toggleFullscreen()} aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} title={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}>{fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}</button>
        </div>
      </div>
    </section>
  );
}
