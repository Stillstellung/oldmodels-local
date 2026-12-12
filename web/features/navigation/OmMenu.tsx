"use client";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { appPath } from "../../lib/app-path";
import { localGuide } from "../../lib/local-guide";

export function OmMenu({
  localSingleUser = false,
  mediaEnabled = false,
}: {
  localSingleUser?: boolean;
  mediaEnabled?: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const archiveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelArchiveClose = () => {
    if (archiveTimer.current) clearTimeout(archiveTimer.current);
    archiveTimer.current = null;
  };
  const scheduleArchiveClose = () => {
    cancelArchiveClose();
    archiveTimer.current = setTimeout(() => {
      setArchiveOpen(false);
      archiveTimer.current = null;
    }, 350);
  };
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node))
        ref.current.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && ref.current?.open) {
        ref.current.open = false;
        ref.current.querySelector("summary")?.focus();
      }
    };
    window.addEventListener("scroll", scheduleArchiveClose, { passive: true });
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", escape);
    return () => {
      cancelClose();
      cancelArchiveClose();
      window.removeEventListener("scroll", scheduleArchiveClose);
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  return (
    <details
      className="om-menu"
      ref={ref}
      onToggle={(event) => {
        if (!event.currentTarget.open) {
          cancelArchiveClose();
          setArchiveOpen(false);
        }
        if (
          event.currentTarget.open &&
          !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        )
          event.currentTarget
            .querySelectorAll<SVGAnimationElement>("animate")
            .forEach((animation) => animation.beginElement());
      }}
      onPointerEnter={(event) => {
        cancelClose();
        if (event.pointerType === "mouse") event.currentTarget.open = true;
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse") return;
        const menu = event.currentTarget;
        cancelClose();
        closeTimer.current = setTimeout(() => {
          if (!menu.contains(document.activeElement) && !menu.matches(":hover"))
            menu.open = false;
          closeTimer.current = null;
        }, 240);
      }}
      onBlur={(event) => {
        // Safari touch taps can blur the summary without focusing the link.
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          event.currentTarget.open = false;
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
          event.preventDefault();
        }
      }}
    >
      <svg
        className="om-filter"
        width="0"
        height="0"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <filter
            id="om-wave"
            x="-50%"
            y="-75%"
            width="200%"
            height="250%"
            colorInterpolationFilters="sRGB"
          >
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.012 0.025"
              numOctaves="1"
              seed="4"
              result="wave"
            >
              <animate
                attributeName="baseFrequency"
                values="0.012 0.025;0.02 0.015;0.012 0.025"
                keyTimes="0;0.5;1"
                dur="0.25s"
                begin="indefinite"
                fill="freeze"
              />
            </feTurbulence>
            <feDisplacementMap
              in="SourceGraphic"
              in2="wave"
              scale="0"
              xChannelSelector="R"
              yChannelSelector="G"
            >
              <animate
                attributeName="scale"
                values="0;20;-7;0"
                keyTimes="0;0.3;0.68;1"
                dur="0.25s"
                begin="indefinite"
                fill="freeze"
                calcMode="spline"
                keySplines="0.2 0 0.3 1;0.3 0 0.4 1;0.2 0 0.3 1"
              />
            </feDisplacementMap>
          </filter>
        </defs>
      </svg>
      <summary className="om-trigger" aria-label="Old Models navigation">
        <span className="om-mark">
          <Image
            sizes="90px"
            priority
            src={appPath("/brand/oldmodels-distressed-mark.png")}
            alt=""
            width={1000}
            height={1000}
          />
        </span>
      </summary>
      <nav
        className="om-panel"
        aria-label="Main navigation"
        onWheel={scheduleArchiveClose}
        onTouchMove={scheduleArchiveClose}
      >
        <div className="om-panel-inner">
          <a href={appPath("/")}>{mediaEnabled ? "Image" : "Sandbox"}</a>
          {mediaEnabled && <>
            <a href={appPath("/audio")}>Audio</a>
            <a href={appPath("/video")}>Video</a>
            <a href={appPath("/media")}>My media</a>
          </>}
          <div
            className="om-archive"
            data-open={archiveOpen}
            onPointerEnter={(event) => {
              cancelArchiveClose();
              if (event.pointerType === "mouse") setArchiveOpen(true);
            }}
            onPointerLeave={(event) => {
              if (event.pointerType !== "mouse") return;
              if (!event.currentTarget.contains(document.activeElement))
                scheduleArchiveClose();
            }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget))
                scheduleArchiveClose();
            }}
            onFocus={cancelArchiveClose}
          >
            <button
              type="button"
              className="om-section"
              aria-expanded={archiveOpen}
              aria-controls="om-archive-categories"
              onClick={() => {
                cancelArchiveClose();
                setArchiveOpen((open) => !open);
              }}
            >
              Archive
            </button>
            <div id="om-archive-categories" className="om-categories">
              <a href={appPath("/archive/image")}>Image</a>
              <a href={appPath("/archive/video")}>Video</a>
              <a href={appPath("/archive/audio")}>Audio</a>
              <span className="om-soon">
                Text <small>(coming soon)</small>
              </span>
            </div>
          </div>
          <a href={localGuide()}>Run locally</a>
          <a href="/about">About</a>
          <a href="/donate">Donate</a>
          {localSingleUser && <div className="om-account-links"><a href={appPath("/account")}>Local library</a></div>}
        </div>
      </nav>
    </details>
  );
}
