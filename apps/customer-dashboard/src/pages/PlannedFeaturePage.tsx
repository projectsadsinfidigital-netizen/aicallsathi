import { Construction } from 'lucide-react';
import { PageHeader } from '@/app/AppShell';
import type { NavItem } from '@/app/navigation';
import { Badge, Card, CardContent } from '@/components/ui/primitives';

/** Clearly marked placeholder for a navigation item whose phase has not shipped yet. */
export function PlannedFeaturePage({ item }: { item: NavItem }) {
  return (
    <>
      <PageHeader title={item.label} />
      <Card>
        <CardContent className="flex flex-col items-center gap-4 py-16 text-center">
          <div className="flex size-14 items-center justify-center rounded-full bg-muted">
            <item.icon className="size-7 text-muted-foreground" aria-hidden />
          </div>
          <Badge variant="warning" className="gap-1">
            <Construction className="size-3" aria-hidden /> Planned feature — Phase {item.phase}
          </Badge>
          <p className="max-w-lg text-sm text-muted-foreground">{item.description}</p>
          <p className="max-w-lg text-xs text-muted-foreground">
            This section is not available yet. Nothing on this page is functional, and no data is collected.
          </p>
        </CardContent>
      </Card>
    </>
  );
}
