import { SUPPORT_CATEGORIES, SUPPORT_PRIORITIES, SUPPORT_STATUSES } from '@voxlead/shared-types';
import { z } from 'zod';

const uuid = z.uuid();
const days = z.coerce.number().int().refine((d) => [7, 30, 90].includes(d), 'Use 7, 30 or 90').default(30);

export const reportQuerySchema = z.object({ days });

// ------------------------------------------------------------------ support
const body = z.string().trim().min(1).max(10000);
export const createTicketSchema = z.object({
  subject: z.string().trim().min(3).max(200),
  category: z.enum(SUPPORT_CATEGORIES).default('question'),
  /** Customers choose low/normal/high; "urgent" is set by VoxLead staff. */
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
  body,
});
export const ticketReplySchema = z.object({ body });
export const ticketListQuerySchema = z.object({ status: z.enum(SUPPORT_STATUSES).optional() });

export const adminTicketListQuerySchema = z.object({
  status: z.enum(SUPPORT_STATUSES).optional(),
  organizationId: uuid.optional(),
});
export const adminTicketReplySchema = z.object({ body, internal: z.boolean().default(false) });
export const adminTicketUpdateSchema = z
  .object({ status: z.enum(SUPPORT_STATUSES), priority: z.enum(SUPPORT_PRIORITIES), assignedTo: uuid.nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

// ------------------------------------------------------------------ Superadmin
export const adminOrganizationsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum(['active', 'suspended', 'deleted']).optional(),
});
export const adminUsersQuerySchema = z.object({ q: z.string().trim().max(120).optional() });
export const suspendOrganizationSchema = z.object({ reason: z.string().trim().min(3).max(500) });
