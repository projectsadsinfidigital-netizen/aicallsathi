import { zodResolver } from '@hookform/resolvers/zod';
import { registerSchema, type RegisterInput } from '@voxlead/validation';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { safeNextPath } from '@/auth/guards';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Alert, Input } from '@/components/ui/primitives';
import { authRedirect, supabase } from '@/lib/supabase';
import { AuthLayout } from './AuthLayout';

export function RegisterPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNextPath(params.get('next'));
  const [formError, setFormError] = React.useState<string | null>(null);

  const form = useForm<RegisterInput>({
    resolver: zodResolver(registerSchema),
    defaultValues: { fullName: '', email: '', password: '', confirmPassword: '', acceptTerms: false as unknown as true },
  });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    const callback = `/auth/callback${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`;
    const { data, error } = await supabase.auth.signUp({
      email: values.email,
      password: values.password,
      options: { data: { full_name: values.fullName }, emailRedirectTo: authRedirect(callback) },
    });
    if (error) {
      setFormError(error.message);
      return;
    }
    // If email confirmation is disabled in Supabase, a session is returned immediately.
    if (data.session) {
      navigate(next, { replace: true });
      return;
    }
    navigate(`/check-email?email=${encodeURIComponent(values.email)}`, { replace: true });
  });

  return (
    <AuthLayout
      title="Create your account"
      description="Start with your account, then set up your organization."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-primary hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="grid gap-4" noValidate>
        {formError && <Alert variant="destructive" title={formError} />}
        <FormField id="fullName" label="Full name" error={errors.fullName?.message}>
          <Input autoComplete="name" {...form.register('fullName')} />
        </FormField>
        <FormField id="email" label="Work email" error={errors.email?.message}>
          <Input type="email" autoComplete="email" {...form.register('email')} />
        </FormField>
        <FormField
          id="password"
          label="Password"
          error={errors.password?.message}
          description="At least 10 characters with upper- and lowercase letters and a number."
        >
          <Input type="password" autoComplete="new-password" {...form.register('password')} />
        </FormField>
        <FormField id="confirmPassword" label="Confirm password" error={errors.confirmPassword?.message}>
          <Input type="password" autoComplete="new-password" {...form.register('confirmPassword')} />
        </FormField>
        <div className="grid gap-1">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" {...form.register('acceptTerms')} />
            <span>
              I agree to the AI Call Sathi Terms of Service and Privacy Policy.
            </span>
          </label>
          {errors.acceptTerms && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {errors.acceptTerms.message}
            </p>
          )}
        </div>
        <Button type="submit" loading={isSubmitting} className="w-full">
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}
