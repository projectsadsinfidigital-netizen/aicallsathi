import { zodResolver } from '@hookform/resolvers/zod';
import { resetPasswordSchema, type ResetPasswordInput } from '@voxlead/validation';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Alert, Input } from '@/components/ui/primitives';
import { FullPageSpinner } from '@/components/ui/states';
import { supabase } from '@/lib/supabase';
import { AuthLayout } from './AuthLayout';

/**
 * Reached from the reset email. supabase-js exchanges the link's code for a
 * short-lived recovery session (detectSessionInUrl), then we set the password.
 */
export function ResetPasswordPage() {
  const { session, loading } = useAuth();
  const navigate = useNavigate();
  const [formError, setFormError] = React.useState<string | null>(null);
  const form = useForm<ResetPasswordInput>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: '', confirmPassword: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async ({ password }) => {
    setFormError(null);
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      setFormError(error.message);
      return;
    }
    toast.success('Password updated.');
    navigate('/', { replace: true });
  });

  if (loading) return <FullPageSpinner />;

  return (
    <AuthLayout title="Choose a new password" footer={<Link to="/login" className="text-primary hover:underline">Back to sign in</Link>}>
      {!session ? (
        <Alert variant="warning" title="This reset link is invalid or has expired">
          <Link to="/forgot-password">Request a new link</Link>.
        </Alert>
      ) : (
        <form onSubmit={onSubmit} className="grid gap-4" noValidate>
          {formError && <Alert variant="destructive" title={formError} />}
          <FormField id="password" label="New password" error={errors.password?.message} description="At least 10 characters with upper- and lowercase letters and a number.">
            <Input type="password" autoComplete="new-password" {...form.register('password')} />
          </FormField>
          <FormField id="confirmPassword" label="Confirm new password" error={errors.confirmPassword?.message}>
            <Input type="password" autoComplete="new-password" {...form.register('confirmPassword')} />
          </FormField>
          <Button type="submit" loading={isSubmitting} className="w-full">
            Update password
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
