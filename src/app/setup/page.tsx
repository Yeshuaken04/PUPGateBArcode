export default function SetupPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-slate-100">
      <section className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-8 shadow-2xl">
        <h1 className="text-2xl font-bold text-white">Supabase configuration required</h1>
        <p className="mt-3 text-slate-300">
          Create <code className="rounded bg-slate-800 px-2 py-1">.env.local</code> in the
          project folder and add the values from your Supabase project settings.
        </p>

        <pre className="mt-6 overflow-x-auto rounded-xl border border-slate-800 bg-slate-950 p-4 text-sm text-sky-300">
          {`NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key-optional-fallback
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
GATE_API_SECRET=replace-with-a-random-secret`}
        </pre>

        <ol className="mt-6 list-decimal space-y-2 pl-5 text-slate-300">
          <li>Open your Supabase project.</li>
          <li>Copy the Project URL and API keys from Project Settings -&gt; API.</li>
          <li>Save the values in <code>.env.local</code>.</li>
          <li>Restart the development server with <code>npm run dev</code>.</li>
        </ol>
      </section>
    </main>
  );
}
