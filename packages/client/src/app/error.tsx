'use client';

import { useEffect } from 'react';

interface ErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function ErrorBoundary({ error, reset }: ErrorProps) {
  useEffect(() => {
    console.error('[Guildly] App Router uncaught component error:', error);
  }, [error]);

  return (
    <main className="h-screen w-screen flex items-center justify-center cosmic-backdrop p-6 bg-[#0b0d12]">
      <div className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-[#11141c]/95 p-6 shadow-2xl backdrop-blur-xl text-center space-y-4">
        <div className="mx-auto h-12 w-12 rounded-2xl bg-rose-500/15 border border-rose-500/40 flex items-center justify-center text-rose-400 font-bold text-xl">
          ⚠
        </div>

        <div className="space-y-1">
          <h2 className="text-base font-semibold text-[#e6e9f0]">Application Exception</h2>
          <p className="text-xs text-[#8b95a7] leading-relaxed">
            An unexpected error occurred within the client interface.
          </p>
        </div>

        {error.message && (
          <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-3 text-left">
            <p className="text-xs font-mono text-rose-300 break-words">{error.message}</p>
            {error.digest && (
              <p className="mt-1 text-[10px] font-mono text-[#6e778c]">Digest: {error.digest}</p>
            )}
          </div>
        )}

        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-medium text-white shadow-lg shadow-indigo-500/20 transition-colors cursor-pointer"
          >
            Try again
          </button>
          <button
            type="button"
            onClick={() => {
              window.location.assign(`${window.location.origin}/`);
            }}
            className="rounded-xl border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-4 py-2 text-xs font-medium text-[#c4cad4] transition-colors cursor-pointer"
          >
            Reload Realm
          </button>
        </div>
      </div>
    </main>
  );
}
