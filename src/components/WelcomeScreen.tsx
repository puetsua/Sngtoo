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
  t,
  recentFiles,
  busy,
  loading,
  onNewFile,
  onOpenFile,
  onOpenRecent,
}: {
  t: TranslationDict;
  recentFiles: WelcomeRecentFile[];
  busy: boolean;
  loading: boolean;
  onNewFile: () => void;
  onOpenFile: () => void;
  onOpenRecent: (path: string) => void;
}) {
  const inactive = loading || busy;
  return (
    <main
      aria-busy={inactive || undefined}
      data-restore-loading={loading ? "true" : undefined}
      className="relative flex min-h-0 flex-1 overflow-y-auto bg-[#0c0d11]"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-[-180px] left-1/2 h-[520px] w-[820px] -translate-x-1/2"
        style={{
          background:
            "radial-gradient(closest-side, rgba(129, 140, 248, 0.14), rgba(129, 140, 248, 0.04) 55%, transparent 100%)",
        }}
      />
      <div className="relative m-auto flex w-[560px] max-w-[calc(100%_-_48px)] flex-col items-center py-8">
        <div
          className={`flex flex-col items-center transition-opacity duration-300 ${
            loading ? "opacity-40" : "opacity-100"
          }`}
        >
          <img
            src="/sngtoo-icon.svg"
            alt="Sngtoo"
            className="h-[66px] w-[66px] rounded-2xl"
          />
          <h1 className="mt-[15px] text-[30px] leading-[1.1] font-semibold tracking-[-0.02em] text-zinc-100">
            Sngtoo
          </h1>
          <p className="mt-2 text-center text-sm text-[#8b8f99]">
            {t.aboutTagline}
          </p>
        </div>

        <div className="mt-[30px] w-full">
          {loading ? (
            <div className="w-full">
              <div
                role="status"
                aria-live="polite"
                className="flex h-[42px] items-center justify-center gap-2 text-base font-medium tracking-[0.01em] text-zinc-200"
              >
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-300" />
                <span>{t.restoringSession}</span>
              </div>
              <div className="mt-[31px] w-full" aria-hidden="true">
                <div className="mb-[13px] h-3 w-[90px] rounded bg-white/[0.07]" />
                <div className="overflow-hidden rounded-xl border border-white/8 bg-[#0f1116]">
                  {SKELETON_ROWS.map((row, index) => (
                    <div
                      key={row.nameWidth}
                      className={`flex h-[54px] items-center gap-3 px-4 ${
                        index > 0 ? "border-t border-white/6" : ""
                      }`}
                    >
                      <span className="h-4 w-4 shrink-0 rounded bg-indigo-300/[0.16]" />
                      <span className="flex min-w-0 flex-1 flex-col gap-[7px]">
                        <span
                          className={`h-2.5 rounded welcome-skeleton-shimmer ${row.nameWidth}`}
                          style={{ animationDelay: row.delay }}
                        />
                        <span
                          className={`h-2 rounded bg-white/5 opacity-70 ${row.pathWidth}`}
                        />
                      </span>
                      <span className="h-3 w-3 shrink-0 rounded-full bg-white/[0.07] opacity-55" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="grid w-full grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={inactive}
                  onClick={onNewFile}
                  className="flex h-[42px] items-center gap-2 rounded-lg bg-indigo-500 px-3.5 text-sm font-semibold text-white shadow-[0_10px_24px_-10px_rgba(99,102,241,0.65)] transition hover:bg-indigo-400 disabled:opacity-60"
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  <span className="flex-1 text-left">{t.docNew}</span>
                  <kbd className="font-mono text-2xs font-normal text-white/70">
                    Ctrl+N
                  </kbd>
                </button>
                <button
                  type="button"
                  disabled={inactive}
                  onClick={onOpenFile}
                  className="flex h-[42px] items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3.5 text-sm font-semibold text-zinc-200 transition hover:bg-white/8 disabled:opacity-60"
                >
                  <FolderOpen className="h-4 w-4 shrink-0 text-indigo-300/70" />
                  <span className="flex-1 truncate text-left">{t.docOpen}</span>
                  <kbd className="font-mono text-2xs font-normal text-zinc-500">
                    Ctrl+O
                  </kbd>
                </button>
              </div>

              {recentFiles.length > 0 && (
                <section className="mt-9 w-full">
                  <h2 className="mb-2.5 text-xs font-medium tracking-[0.01em] text-zinc-400">
                    {t.docRecent}
                  </h2>
                  <div className="divide-y divide-white/6 overflow-hidden rounded-xl border border-white/8 bg-[#0f1116]">
                    {recentFiles.map((file) => (
                      <button
                        key={file.path}
                        type="button"
                        title={file.path}
                        disabled={inactive}
                        onClick={() => onOpenRecent(file.path)}
                        className="flex h-[54px] w-full items-center gap-3 px-4 text-left transition hover:bg-white/[0.04] disabled:opacity-60"
                      >
                        <FileText className="h-4 w-4 shrink-0 text-indigo-300/80" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-zinc-100">
                            {file.fileName}
                          </span>
                          {file.directory && (
                            <span className="mt-0.5 block truncate text-2xs text-zinc-500">
                              {file.directory}
                            </span>
                          )}
                        </span>
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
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
