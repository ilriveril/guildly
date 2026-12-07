import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="h-screen w-screen flex items-center justify-center cosmic-backdrop p-6 bg-[#0b0d12]">
      <div className="w-full max-w-md rounded-2xl border border-[#232a3b] bg-[#11141c]/95 p-6 shadow-2xl backdrop-blur-xl text-center space-y-4">
        <div className="mx-auto h-12 w-12 rounded-2xl bg-cyan-500/15 border border-cyan-400/40 glow-cyan flex items-center justify-center text-cyan-300 font-bold text-xl">
          404
        </div>

        <div className="space-y-1">
          <h2 className="text-base font-semibold text-[#e6e9f0]">Page Not Found</h2>
          <p className="text-xs text-[#9ca6ba] leading-relaxed">
            The requested destination or channel does not exist in this realm.
          </p>
        </div>

        <div className="pt-2">
          <Link
            href="/"
            className="inline-block rounded-xl bg-indigo-600 hover:bg-indigo-500 px-5 py-2 text-xs font-medium text-white shadow-lg shadow-indigo-500/20 transition-colors"
          >
            Return to Guild Workspace
          </Link>
        </div>
      </div>
    </main>
  );
}
