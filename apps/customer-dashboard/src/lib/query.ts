import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: (count, error) => {
          // Don't retry client errors (auth, permission, validation, not found).
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
          return count < 2;
        },
      },
    },
  });
}

export const queryKeys = {
  me: ['me'] as const,
  members: (orgId: string) => ['org', orgId, 'members'] as const,
  invitations: (orgId: string, status: string) => ['org', orgId, 'invitations', status] as const,
  auditLogs: (orgId: string) => ['org', orgId, 'audit-logs'] as const,
  invitationPreview: (token: string) => ['invitation-preview', token] as const,
};
