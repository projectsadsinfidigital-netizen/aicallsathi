import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { Toaster } from 'sonner';
import { AuthProvider } from '@/auth/AuthProvider';
import { envError } from '@/lib/env';
import { createQueryClient } from '@/lib/query';
import './index.css';

function ConfigError({ message }: { message: string }) {
  return (
    <div className="mx-auto max-w-xl p-8">
      <h1 className="text-xl font-semibold">AI Call Sathi is not configured</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Copy <code>.env.example</code> to <code>.env</code> in the repository root, fill in the public values, then restart{' '}
        <code>pnpm dev</code>.
      </p>
      <pre className="mt-4 overflow-x-auto rounded-lg bg-muted p-4 text-xs">{message}</pre>
    </div>
  );
}

const root = createRoot(document.getElementById('root')!);

if (envError) {
  root.render(<ConfigError message={envError} />);
} else {
  // Import lazily so a misconfigured env never initializes the Supabase client.
  const { createAppRouter } = await import('@/app/router');
  const queryClient = createQueryClient();
  const router = createAppRouter();
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <RouterProvider router={router} />
          <Toaster richColors position="top-right" closeButton />
        </AuthProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
