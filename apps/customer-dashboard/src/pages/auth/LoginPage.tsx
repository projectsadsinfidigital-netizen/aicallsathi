import { zodResolver } from '@hookform/resolvers/zod';
import { loginSchema, type LoginInput } from '@voxlead/validation';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { safeNextPath } from '@/auth/guards';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Alert, Input } from '@/components/ui/primitives';
import { authRedirect, supabase } from '@/lib/supabase';
import { AuthLayout } from './AuthLayout';

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNextPath(params.get('next'));
  const [formError, setFormError] = React.useState<string | null>(null);
  const [unconfirmedEmail, setUnconfirmedEmail] = React.useState<string | null>(null);

  const form = useForm<LoginInput>({ resolver: zodResolver(loginSchema), defaultValues: { email: '', password: '' } });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    setUnconfirmedEmail(null);
    const { error } = await supabase.auth.signInWithPassword(values);
    if (error) {
      if (error.code === 'email_not_confirmed') {
        setUnconfirmedEmail(values.email);
        return;
      }
      // Same message for unknown email and wrong password (no account enumeration).
      setFormError(error.code === 'invalid_credentials' ? 'Incorrect email or password.' : error.message);
      return;
    }
    navigate(next, { replace: true });
  });

  async function resendConfirmation() {
    if (!unconfirmedEmail) return;
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: unconfirmedEmail,
      options: { emailRedirectTo: authRedirect('/auth/callback') },
    });
    if (error) toast.error(error.message);
    else toast.success('Confirmation email sent. Check your inbox.');
  }

  return (
    <AuthLayout
      title="Sign in to AI Call Sathi"
      description="Welcome back. Enter your details to continue."
      footer={
        <>
          New to AI Call Sathi?{' '}
          <Link to={`/register${params.get('next') ? `?next=${encodeURIComponent(next)}` : ''}`} className="font-medium text-primary hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="grid gap-4" noValidate>
        {formError && <Alert variant="destructive" title={formError} />}
        {unconfirmedEmail && (
          <Alert variant="warning" title="Confirm your email first">
            We sent a confirmation link to {unconfirmedEmail}.{' '}
            <button type="button" className="font-medium underline" onClick={resendConfirmation}>
              Resend email
            </button>
          </Alert>
        )}
        <FormField id="email" label="Email" error={errors.email?.message}>
          <Input type="email" autoComplete="email" {...form.register('email')} />
        </FormField>
        <FormField id="password" label="Password" error={errors.password?.message}>
          <Input type="password" autoComplete="current-password" {...form.register('password')} />
        </FormField>
        <div className="-mt-1 text-right">
          <Link to="/forgot-password" className="text-sm text-primary hover:underline">
            Forgot password?
          </Link>
        </div>
        <Button type="submit" loading={isSubmitting} className="w-full">
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}
