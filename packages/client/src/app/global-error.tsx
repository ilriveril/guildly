'use client';

import { useEffect } from 'react';

interface GlobalErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function GlobalError({ error, reset }: GlobalErrorProps) {
  useEffect(() => {
    console.error('[Guildly] Root Layout global failure:', error);
  }, [error]);

  return (
    <html lang="en" className="dark h-full">
      <body className="h-full bg-[#0b0d12] text-[#e6e9f0] flex items-center justify-center p-6 antialiased font-sans">
        <div className="w-full max-w-md rounded-2xl border border-rose-500/40 bg-[#11141c] p-6 shadow-2xl text-center space-y-4">
          <div className="mx-auto h-12 w-12 rounded-2xl bg-rose-500/20 border border-rose-500/50 flex items-center justify-center text-rose-400 font-bold text-xl">
            ✕
          </div>

          <div className="space-y-1">
            <h2 className="text-base font-semibold text-white">System Critical Error</h2>
            <p className="text-xs text-[#8b95a7] leading-relaxed">
              The root layout failed to initialize.
            </p>
          </div>

          {error.message && (
            <div className="rounded-xl border border-[#232a3b] bg-[#07080c] p-3 text-left">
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
              className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-medium text-white shadow-lg cursor-pointer"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={() => {
                window.location.assign(`${window.location.origin}/`);
              }}
              className="rounded-xl border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-4 py-2 text-xs font-medium text-[#c4cad4] cursor-pointer"
            >
              Reload Application
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
