import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ActivityDTO,
  ContactDTO,
  CrmConfigDTO,
  LeadDTO,
  LeadListItemDTO,
  LeadPageDTO,
  MemberDTO,
  NoteDTO,
  PipelineDTO,
  TaskDTO,
} from '@voxlead/shared-types';
import { api } from '@/lib/api';

export const crmKeys = {
  all: (orgId: string) => ['org', orgId, 'crm'] as const,
  config: (orgId: string) => ['org', orgId, 'crm', 'config'] as const,
  leads: (orgId: string, params: string) => ['org', orgId, 'crm', 'leads', params] as const,
  lead: (orgId: string, id: string) => ['org', orgId, 'crm', 'lead', id] as const,
  notes: (orgId: string, id: string) => ['org', orgId, 'crm', 'lead', id, 'notes'] as const,
  activities: (orgId: string, id: string) => ['org', orgId, 'crm', 'lead', id, 'activities'] as const,
  tasks: (orgId: string, params: string) => ['org', orgId, 'crm', 'tasks', params] as const,
  pipeline: (orgId: string, params: string) => ['org', orgId, 'crm', 'pipeline', params] as const,
  contacts: (orgId: string, params: string) => ['org', orgId, 'crm', 'contacts', params] as const,
  contact: (orgId: string, id: string) => ['org', orgId, 'crm', 'contact', id] as const,
};

export const crmBase = (orgId: string) => `/organizations/${orgId}/crm`;

export function toQuery(params: Record<string, string | number | undefined | null>): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  return s.toString();
}

export function useCrmConfig(orgId: string) {
  return useQuery({
    queryKey: crmKeys.config(orgId),
    queryFn: ({ signal }) => api.get<CrmConfigDTO>(`${crmBase(orgId)}/config`, signal),
    staleTime: 60_000,
  });
}

export function useLeads(orgId: string, params: Record<string, string | number | undefined>) {
  const qs = toQuery(params);
  return useQuery({
    queryKey: crmKeys.leads(orgId, qs),
    queryFn: ({ signal }) => api.get<LeadPageDTO>(`${crmBase(orgId)}/leads?${qs}`, signal),
    placeholderData: keepPreviousData,
  });
}

export function useLead(orgId: string, id: string) {
  return useQuery({ queryKey: crmKeys.lead(orgId, id), queryFn: ({ signal }) => api.get<LeadDTO>(`${crmBase(orgId)}/leads/${id}`, signal) });
}

export function useNotes(orgId: string, id: string) {
  return useQuery({ queryKey: crmKeys.notes(orgId, id), queryFn: ({ signal }) => api.get<NoteDTO[]>(`${crmBase(orgId)}/leads/${id}/notes`, signal) });
}

export function useActivities(orgId: string, id: string) {
  return useQuery({ queryKey: crmKeys.activities(orgId, id), queryFn: ({ signal }) => api.get<ActivityDTO[]>(`${crmBase(orgId)}/leads/${id}/activities`, signal) });
}

export function useTasks(orgId: string, params: Record<string, string | undefined>) {
  const qs = toQuery(params);
  return useQuery({ queryKey: crmKeys.tasks(orgId, qs), queryFn: ({ signal }) => api.get<TaskDTO[]>(`${crmBase(orgId)}/tasks?${qs}`, signal) });
}

export function usePipeline(orgId: string, assignedTo?: string) {
  const qs = toQuery({ assignedTo });
  return useQuery({ queryKey: crmKeys.pipeline(orgId, qs), queryFn: ({ signal }) => api.get<PipelineDTO>(`${crmBase(orgId)}/pipeline?${qs}`, signal) });
}

export type ContactRow = ContactDTO & { leadCount: number };
export function useContacts(orgId: string, params: Record<string, string | number | undefined>) {
  const qs = toQuery(params);
  return useQuery({
    queryKey: crmKeys.contacts(orgId, qs),
    queryFn: ({ signal }) => api.get<{ items: ContactRow[]; total: number; page: number; pageSize: number }>(`${crmBase(orgId)}/contacts?${qs}`, signal),
    placeholderData: keepPreviousData,
  });
}

export function useContact(orgId: string, id: string) {
  return useQuery({
    queryKey: crmKeys.contact(orgId, id),
    queryFn: ({ signal }) => api.get<{ contact: ContactDTO; leads: LeadListItemDTO[] }>(`${crmBase(orgId)}/contacts/${id}`, signal),
  });
}

/** Team members (for assignment pickers). */
export function useMembers(orgId: string) {
  return useQuery({
    queryKey: ['org', orgId, 'members'],
    queryFn: ({ signal }) => api.get<MemberDTO[]>(`/organizations/${orgId}/members`, signal),
    staleTime: 60_000,
  });
}

export function useInvalidateCrm(orgId: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: crmKeys.all(orgId) });
}

export function scoreVariant(score: number): 'success' | 'warning' | 'secondary' {
  return score >= 70 ? 'success' : score >= 40 ? 'warning' : 'secondary';
}
