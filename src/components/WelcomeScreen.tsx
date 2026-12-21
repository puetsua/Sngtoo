import { ChevronRight, FileText, FolderOpen, Loader2, Plus } from "lucide-react";
import type { TranslationDict } from "../i18n";

export interface WelcomeRecentFile {
  path: string;
  fileName: string;
  directory: string;
}

const SKELETON_ROWS = [
  { nameWidth: "w-[162px]", pathWidth: "w-[132px]", delay: "0s" },
  { nameWidth: "w-[128px]", pathWidth: "w-[104px]", delay: "-0.35s" },
  { nameWidth: "w-[146px]", pathWidth: "w-[118px]", delay: "-0.7s" },
  { nameWidth: "w-[186px]", pathWidth: "w-[138px]", delay: "-1.05s" },
] as const;

export function WelcomeScreen({
  t, recentFiles, busy, loading, loadingLabel, onNewFile, onOpenFile, onOpenRecent,
}: {
  t: TranslationDict;
  recentFiles: WelcomeRecentFile[];
  busy: boolean;
  loading: boolean;
  loadingLabel?: string;
  onNewFile: () => void;
  onOpenFile: () => void;
  onOpenRecent: (path: string) => void;
}) {
  const inactive = loading || busy;
  return (
    <main aria-busy={inactive || undefined} data-restore-loading={loading ? "true" : undefined}
      className="relative flex min-h-0 flex-1 overflow-y-auto bg-canvas"
    >
      <div aria-hidden="true" className="pointer-events-none absolute top-[-180px] left-1/2 h-[520px] w-[820px] -translate-x-1/2 welcome-glow" />
      <div className="relative m-auto flex w-[560px] max-w-[calc(100%_-_48px)] flex-col items-center py-8">
        <div className="flex flex-col items-center">
          <img src={loading ? "/sngtoo-icon-muted.svg" : "/sngtoo-icon.svg"} alt="Sngtoo" className="h-[66px] w-[66px] rounded-overlay" />
          <h1 className="mt-4 text-3xl leading-tight font-semibold tracking-tight text-fg-strong">Sngtoo</h1>
          <p className="mt-2 text-center text-sm text-fg-muted">{t.aboutTagline}</p>
        </div>

        <div className="mt-7 w-full">
          {loading ? (
            <div className="w-full">
              <div role="status" aria-live="polite" className="flex h-[42px] items-center justify-center gap-2 text-base font-medium text-fg">
                <Loader2 aria-hidden="true" className="h-icon-md w-icon-md shrink-0 animate-spin text-fg-accent" />
                <span>{loadingLabel ?? t.restoringSession}</span>
              </div>
              <div className="mt-8 w-full" aria-hidden="true">
                <div className="mb-3 h-3 w-[90px] rounded-chip bg-state-hover" />
                <div className="overflow-hidden rounded-overlay border border-line-subtle bg-surface">
                  {SKELETON_ROWS.map((row, i) => (
                    <div key={row.nameWidth} className={`flex h-[54px] items-center gap-3 px-4 ${i > 0 ? "border-t border-line-subtle" : ""}`}>
                      <span className="h-icon-md w-icon-md shrink-0 rounded-chip bg-accent-subtle" />
                      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <span className={`h-2.5 rounded-chip welcome-skeleton-shimmer ${row.nameWidth}`} style={{ animationDelay: row.delay }} />
                        <span className={`h-2 rounded-chip bg-state-hover opacity-70 ${row.pathWidth}`} />
                      </span>
                      <span className="h-3 w-3 shrink-0 rounded-pill bg-state-hover opacity-55" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="grid w-full grid-cols-2 gap-3">
                <button type="button" disabled={inactive} onClick={onNewFile}
                  className="ds-focus-ring flex h-[42px] items-center gap-2 rounded-control bg-accent-solid px-3.5 text-sm font-semibold text-fg-on-accent shadow-md transition hover:bg-accent-solid-hover disabled:opacity-60"
                >
                  <Plus aria-hidden="true" className="h-icon-md w-icon-md shrink-0" />
                  <span className="flex-1 text-left">{t.docNew}</span>
                  <kbd className="font-mono text-2xs font-normal text-fg-on-accent/70">Ctrl+N</kbd>
                </button>
                <button type="button" disabled={inactive} onClick={onOpenFile}
                  className="ds-focus-ring flex h-[42px] items-center gap-2 rounded-control border border-line-control bg-state-hover px-3.5 text-sm font-semibold text-fg transition hover:bg-state-active disabled:opacity-60"
                >
                  <FolderOpen aria-hidden="true" className="h-icon-md w-icon-md shrink-0 text-fg-accent" />
                  <span className="flex-1 truncate text-left">{t.docOpen}</span>
                  <kbd className="font-mono text-2xs font-normal text-fg-subtle">Ctrl+O</kbd>
                </button>
              </div>

              {recentFiles.length > 0 && (
                <section className="mt-9 w-full">
                  <h2 className="mb-2.5 text-xs font-medium text-fg-muted">{t.docRecent}</h2>
                  <div className="divide-y divide-line-subtle overflow-hidden rounded-overlay border border-line-subtle bg-surface">
                    {recentFiles.map((file) => (
                      <button key={file.path} type="button" title={file.path} disabled={inactive} onClick={() => onOpenRecent(file.path)}
                        className="ds-focus-ring flex h-[54px] w-full items-center gap-3 px-4 text-left transition hover:bg-state-hover disabled:opacity-60"
                      >
                        <FileText aria-hidden="true" className="h-icon-md w-icon-md shrink-0 text-fg-accent" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-fg-strong">{file.fileName}</span>
                          {file.directory && <span className="mt-0.5 block truncate text-2xs text-fg-subtle">{file.directory}</span>}
                        </span>
                        <ChevronRight aria-hidden="true" className="h-icon-sm w-icon-sm shrink-0 text-fg-subtle" />
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
