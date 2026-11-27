import { Mail } from 'lucide-react';
import * as React from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { authRedirect, supabase } from '@/lib/supabase';
import { AuthLayout } from './AuthLayout';

export function CheckEmailPage() {
  const [params] = useSearchParams();
  const email = params.get('email') ?? '';
  const [sending, setSending] = React.useState(false);

  async function resend() {
    if (!email) return;
    setSending(true);
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email,
      options: { emailRedirectTo: authRedirect('/auth/callback') },
    });
    setSending(false);
    if (error) toast.error(error.message);
    else toast.success('Confirmation email sent again.');
  }

  return (
    <AuthLayout title="Check your email" footer={<Link to="/login" className="text-primary hover:underline">Back to sign in</Link>}>
      <div className="flex flex-col items-center gap-4 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-accent">
          <Mail className="size-6 text-primary" aria-hidden />
        </div>
        <p className="text-sm text-muted-foreground">
          If an account can be created for <span className="font-medium text-foreground">{email || 'your email'}</span>, we&apos;ve
          sent a confirmation link. Open it to verify your email and finish signing up.
        </p>
        <p className="text-xs text-muted-foreground">
          Local development: emails are captured by Supabase&apos;s mail viewer at{' '}
          <a href="http://127.0.0.1:54324" target="_blank" rel="noreferrer" className="underline">
            127.0.0.1:54324
          </a>
          .
        </p>
        {email && (
          <Button variant="outline" onClick={resend} loading={sending}>
            Resend email
          </Button>
        )}
      </div>
    </AuthLayout>
  );
}
