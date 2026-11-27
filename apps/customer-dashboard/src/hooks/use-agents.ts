import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AgentDTO, AgentSummaryDTO, AgentTemplateDTO, AgentVersionDTO, KnowledgeDocumentDTO, TestRunDTO, TranscriptTurn } from '@voxlead/shared-types';
import { api } from '@/lib/api';

export const agentsBase = (orgId: string) => `/organizations/${orgId}/agents`;
const key = (orgId: string, ...rest: string[]) => ['org', orgId, 'agents', ...rest] as const;

export function useAgents(orgId: string, status: 'active' | 'archived') {
  return useQuery({ queryKey: key(orgId, 'list', status), queryFn: ({ signal }) => api.get<AgentSummaryDTO[]>(`${agentsBase(orgId)}?status=${status}`, signal) });
}
export function useAgentTemplates(orgId: string) {
  return useQuery({ queryKey: key(orgId, 'templates'), queryFn: ({ signal }) => api.get<AgentTemplateDTO[]>(`${agentsBase(orgId)}/templates`, signal), staleTime: 10 * 60_000 });
}
export function useAgent(orgId: string, id: string) {
  return useQuery({ queryKey: key(orgId, id), queryFn: ({ signal }) => api.get<AgentDTO>(`${agentsBase(orgId)}/${id}`, signal) });
}
export function useAgentVersions(orgId: string, id: string) {
  return useQuery({ queryKey: key(orgId, id, 'versions'), queryFn: ({ signal }) => api.get<AgentVersionDTO[]>(`${agentsBase(orgId)}/${id}/versions`, signal) });
}
export function useKnowledge(orgId: string, id: string) {
  return useQuery({ queryKey: key(orgId, id, 'knowledge'), queryFn: ({ signal }) => api.get<KnowledgeDocumentDTO[]>(`${agentsBase(orgId)}/${id}/knowledge`, signal) });
}
export function usePreview(orgId: string, id: string, enabled: boolean) {
  return useQuery({
    queryKey: key(orgId, id, 'preview'),
    queryFn: ({ signal }) => api.get<{ systemPrompt: string; opening: TranscriptTurn[]; problems: string[] }>(`${agentsBase(orgId)}/${id}/preview`, signal),
    enabled,
  });
}
export function useTestRuns(orgId: string, id: string, enabled: boolean) {
  return useQuery({ queryKey: key(orgId, id, 'runs'), queryFn: ({ signal }) => api.get<TestRunDTO[]>(`${agentsBase(orgId)}/${id}/test-runs`, signal), enabled });
}
export function useInvalidateAgents(orgId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['org', orgId, 'agents'] });
}
