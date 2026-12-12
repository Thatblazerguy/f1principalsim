import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, X } from 'lucide-react';
import './news.css';

export type NewsArticleData = {
  id: string;
  kind: 'takeover' | 'new-team' | string;
  outlet: string;
  kicker: string;
  dateline: string;
  season: number;
  day?: number;
  headline: string;
  standfirst: string;
  body: string[];
  quote?: { text: string; by: string };
  facts?: { label: string; value: string }[];
  teamName: string;
  color: string;
  principal?: string;
};

const EASE = [0.22, 1, 0.36, 1] as const;

function Article({ a, onClose, cta }: { a: NewsArticleData; onClose?: () => void; cta?: React.ReactNode }) {
  const reduce = useReducedMotion();
  const rise = (delay: number) => (reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 0.2, delay } }
    : { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.45, ease: EASE, delay } });
  const [lead, ...rest] = a.body;

  return (
    <article className="na-paper" style={{ ['--na-team' as string]: a.color }} aria-labelledby={`${a.id}-h`}>
      <header className="na-masthead">
        <span className="na-outlet">{a.outlet}</span>
        <span className="na-meta">{a.season} season · Pre-season</span>
        {onClose && (
          <button type="button" className="na-close" onClick={onClose} aria-label="Close article"><X size={18} /></button>
        )}
      </header>

      <motion.div {...rise(0.05)}>
        <span className="na-kicker"><span className="na-kicker-bar" />{a.kicker}</span>
        <h1 id={`${a.id}-h`} className="na-headline">{a.headline}</h1>
        <p className="na-standfirst">{a.standfirst}</p>
      </motion.div>

      <motion.div className="na-hero" {...rise(0.12)} aria-hidden>
        <span className="na-hero-name">{a.teamName}</span>
        <span className="na-hero-stripe" />
      </motion.div>

      <motion.div className="na-grid" {...rise(0.18)}>
        <div className="na-body">
          <p><span className="na-dateline">{a.dateline.toUpperCase()} —</span> {lead}</p>
          {a.quote && (
            <blockquote className="na-quote">
              <p>“{a.quote.text}”</p>
              <cite>{a.quote.by}</cite>
            </blockquote>
          )}
          {rest.map((para, i) => <p key={i}>{para}</p>)}
        </div>
        {a.facts?.length ? (
          <aside className="na-facts" aria-label="Key facts">
            <span className="na-facts-title">At a glance</span>
            <dl>
              {a.facts.map(f => (
                <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>
              ))}
            </dl>
          </aside>
        ) : null}
      </motion.div>

      {cta && <div className="na-cta-row">{cta}</div>}
    </article>
  );
}

/** Full-page announcement shown once, right after a career starts. */
export function NewsAnnouncementPage({ article, onContinue }: { article: NewsArticleData; onContinue: () => void }) {
  const btnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { window.scrollTo(0, 0); }, []);
  return (
    <div className="na-page">
      <Article
        a={article}
        cta={
          <button ref={btnRef} type="button" className="na-cta" onClick={onContinue}>
            {article.kind === 'takeover' ? 'Walk into the factory' : 'Open team HQ'} <ArrowRight size={16} strokeWidth={2.5} />
          </button>
        }
      />
    </div>
  );
}

/** Same article in a dismissible overlay, for re-reading from the hub. */
export function NewsArticleModal({ article, onClose }: { article: NewsArticleData; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // Portal to <body>: hub content sits inside transformed containers that would trap a fixed overlay.
  return createPortal(
    <div className="na-overlay" role="dialog" aria-modal="true" aria-label={article.headline} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: EASE }} className="na-overlay-inner">
        <Article a={article} onClose={onClose} />
      </motion.div>
    </div>,
    document.body,
  );
}
