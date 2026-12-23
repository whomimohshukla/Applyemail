import { useEffect, useRef, useState } from "react";
import { Maximize, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { Glyph } from "./Glyph.js";

type TourVideoElementRef = { current: HTMLVideoElement | null };

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * Lightweight custom player for the landing-page product tour.
 * Autoplay (muted) only while on screen — IntersectionObserver pauses it
 * when scrolled away so it never burns CPU/battery off-screen.
 */
export function TourVideo({
  src,
  poster,
  videoRef: externalVideoRef
}: {
  src: string;
  poster: string;
  videoRef?: TourVideoElementRef;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const ownVideoRef = useRef<HTMLVideoElement | null>(null);
  const videoRef = externalVideoRef ?? ownVideoRef;
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const userPausedRef = useRef(false);
  const visibleRef = useRef(false);

  // Play while visible, pause while off-screen (unless the user paused).
  // A low threshold + retry on canplay/visibility keeps autoplay reliable
  // when the preview is only partly on screen while scrolling.
  useEffect(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video) return;

    const tryPlay = () => {
      if (document.visibilityState === "hidden") return;
      const attempt = video.play();
      if (attempt) void attempt.catch(() => setPlaying(false));
    };

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          visibleRef.current = entry.isIntersecting;
          if (entry.isIntersecting) {
            if (!userPausedRef.current) tryPlay();
          } else {
            video.pause();
          }
        });
      },
      { threshold: 0.15 }
    );
    observer.observe(container);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && visibleRef.current && !userPausedRef.current) {
        tryPlay();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      userPausedRef.current = false;
      void video.play().catch(() => setPlaying(false));
    } else {
      userPausedRef.current = true;
      video.pause();
    }
  }

  function toggleMute() {
    const video = videoRef.current;
    if (!video) return;
    const next = !muted;
    video.muted = next;
    setMuted(next);
    if (!next) userPausedRef.current = false;
  }

  function seek(event: React.MouseEvent<HTMLButtonElement>) {
    const video = videoRef.current;
    if (!video || !duration) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    video.currentTime = ratio * duration;
    setProgress(ratio);
    setCurrentTime(video.currentTime);
  }

  function goFullscreen() {
    const container = containerRef.current;
    if (!container) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void container.requestFullscreen?.().catch(() => undefined);
  }

  return (
    <div
      ref={containerRef}
      className="group/video relative aspect-video w-full overflow-hidden rounded-[24px] border border-white/60 bg-[#1f331c] shadow-[0_40px_90px_-35px_rgba(26,44,23,0.65)]"
    >
      <video
        ref={videoRef}
        src={src}
        poster={poster}
        autoPlay
        muted={muted}
        loop
        playsInline
        preload="metadata"
        className="absolute inset-0 h-full w-full object-contain"
        onPlay={() => {
          userPausedRef.current = false;
          setPlaying(true);
        }}
        onPause={() => setPlaying(false)}
        onCanPlay={() => {
          const video = videoRef.current;
          if (video && visibleRef.current && !userPausedRef.current && video.paused) {
            const attempt = video.play();
            if (attempt) void attempt.catch(() => setPlaying(false));
          }
        }}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          if (video.duration) setProgress(video.currentTime / video.duration);
          setCurrentTime(video.currentTime);
        }}
        onClick={togglePlay}
        aria-label="ApplyEmail product tour video"
      />

      {!playing && (
        <button
          type="button"
          onClick={togglePlay}
          aria-label="Play product tour video"
          className="absolute inset-0 z-10 grid place-items-center bg-[#1f331c]/30 transition hover:bg-[#1f331c]/40"
        >
          <span className="grid size-16 place-items-center rounded-full bg-white text-neutral-900 shadow-2xl transition duration-300 hover:scale-110 sm:size-[72px]">
            <Play size={26} fill="currentColor" strokeWidth={0} className="ml-1" />
          </span>
        </button>
      )}

      <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-[#12200f]/80 via-[#1a2d17]/40 to-transparent px-3.5 pb-3 pt-10 opacity-0 transition-opacity duration-300 group-hover/video:opacity-100 focus-within:opacity-100 max-sm:opacity-100">
        <button
          type="button"
          onClick={seek}
          aria-label="Seek through product tour video"
          className="group/bar relative block h-10 w-full cursor-pointer"
        >
          <span className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-white/25 transition group-hover/bar:h-2" aria-hidden="true" />
          <span
            className="absolute left-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[#ef8556] transition-[height] group-hover/bar:h-2"
            style={{ width: `${Math.round(progress * 100)}%` }}
            aria-hidden="true"
          />
          <span
            className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white opacity-0 shadow-md transition group-hover/bar:opacity-100"
            style={{ left: `${Math.round(progress * 100)}%` }}
            aria-hidden="true"
          />
        </button>
        <div className="flex items-center gap-1.5 text-white">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? "Pause product tour video" : "Play product tour video"}
            className="grid size-10 place-items-center rounded-full transition hover:bg-white/15"
          >
            <Glyph icon={playing ? Pause : Play} size={15} />
          </button>
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? "Unmute product tour video" : "Mute product tour video"}
            className="grid size-10 place-items-center rounded-full transition hover:bg-white/15"
          >
            <Glyph icon={muted ? VolumeX : Volume2} size={15} />
          </button>
          <span className="ml-1 text-[11px] font-medium tabular-nums text-white/85">
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>
          <span className="ml-auto hidden text-[10px] font-medium uppercase tracking-[.14em] text-white/60 sm:block">
            Product tour
          </span>
          <button
            type="button"
            onClick={goFullscreen}
            aria-label="Watch product tour in fullscreen"
            className="ml-auto grid size-10 place-items-center rounded-full transition hover:bg-white/15 sm:ml-0"
          >
            <Glyph icon={Maximize} size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}
