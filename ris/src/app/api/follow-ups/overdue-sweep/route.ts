import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import {
  computeFollowUpKpis,
  evaluateOverdueViaAgent,
  listFollowUpCases,
} from '@/lib/follow-up-client';
import type {
  FollowUpEscalationEvent,
  FollowUpStatus,
} from '@/lib/types';

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, [
    'ADMIN',
    'SCHEDULING_COORDINATOR',
    'RADIOLOGIST',
    'DOCTOR',
  ]);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json().catch(() => ({}))) as {
      as_of_date?: string;
    };
    const asOfDate = body.as_of_date?.trim() || undefined;

    const db = getDb();
    const activeCases = listFollowUpCases(db).filter(
      (c) => c.status !== 'completed' && c.status !== 'closed'
    );

    if (activeCases.length === 0) {
      return NextResponse.json({
        as_of_date: asOfDate || new Date().toISOString().slice(0, 10),
        total_evaluated: 0,
        overdue_count: 0,
        escalated_count: 0,
        results: [],
        cases: listFollowUpCases(db),
        kpis: computeFollowUpKpis(db),
      });
    }

    const evalInput = activeCases.map((c) => ({
      case_id: c.case_id,
      status: c.status,
      urgent_flag: c.urgent_flag === 1,
      due_date: c.due_date,
      closure_reason: c.closure_reason,
    }));

    const agentRes = await evaluateOverdueViaAgent(evalInput, asOfDate);
    if (!agentRes.ok || !agentRes.data) {
      return NextResponse.json(
        {
          offline: agentRes.offline,
          error:
            agentRes.error ||
            'Follow-Up & Close Agent (:8092) offline for overdue sweep.',
        },
        { status: agentRes.offline ? 503 : 502 }
      );
    }

    const results = Array.isArray(agentRes.data.results)
      ? (agentRes.data.results as Array<{
          case_id: string;
          overdue: boolean;
          days_overdue: number;
          escalation_level: number;
          escalated_to?: string | null;
          tier_name?: string | null;
          target_role?: string | null;
          reminder_due?: boolean;
          reminder_milestone?: string | null;
          recommended_status?: string;
          reason?: string;
        }>)
      : [];

    const caseMap = new Map(activeCases.map((c) => [c.case_id, c]));
    const ts = nowIso();

    db.transaction(() => {
      for (const r of results) {
        const existing = caseMap.get(r.case_id);
        if (!existing) continue;

        const nextOverdue = r.overdue ? 1 : 0;
        const nextDaysOverdue = Number(r.days_overdue ?? 0);
        const nextLevel = Number(r.escalation_level ?? 0);
        const history: FollowUpEscalationEvent[] = Array.isArray(
          existing.escalation_history
        )
          ? [...existing.escalation_history]
          : [];

        if (r.overdue || nextLevel > existing.escalation_level) {
          history.push({
            timestamp: ts,
            level: nextLevel,
            tier_name:
              r.tier_name ||
              r.escalated_to ||
              (nextLevel >= 3
                ? 'Department Lead / Quality Team'
                : nextLevel === 2
                  ? 'Referring Provider'
                  : 'Coordinator'),
            target_role:
              r.target_role ||
              (nextLevel >= 3
                ? 'ADMIN'
                : nextLevel === 2
                  ? 'DOCTOR'
                  : 'SCHEDULING_COORDINATOR'),
            days_overdue: nextDaysOverdue,
            reason:
              r.reason ||
              `Overdue sweep (${nextDaysOverdue}d overdue, Tier ${nextLevel})`,
            reminder_sent: Boolean(r.reminder_due),
          });
        }

        let nextStatus: FollowUpStatus = existing.status;
        if (r.recommended_status === 'escalated' || r.overdue) {
          nextStatus = 'escalated';
        }

        const nextOwnerRole =
          nextStatus === 'escalated'
            ? r.target_role ||
              (nextLevel >= 3
                ? 'ADMIN'
                : nextLevel === 2
                  ? 'DOCTOR'
                  : existing.owner_role)
            : existing.owner_role;
        const nextOwnerName =
          nextStatus === 'escalated'
            ? r.escalated_to || existing.owner_name
            : existing.owner_name;

        db.prepare(
          `UPDATE follow_up_cases
           SET overdue = ?,
               days_overdue = ?,
               escalation_level = ?,
               escalation_history_json = ?,
               status = ?,
               owner_role = ?,
               owner_name = ?,
               updated_at = ?
           WHERE case_id = ?`
        ).run(
          nextOverdue,
          nextDaysOverdue,
          nextLevel,
          JSON.stringify(history),
          nextStatus,
          nextOwnerRole,
          nextOwnerName,
          ts,
          r.case_id
        );
      }
    })();

    writeAuditLog(db, {
      event_type: 'IFFA_OVERDUE_SWEEP',
      actor_username: auth.user.username,
      details: `Overdue sweep (as_of=${String(agentRes.data.as_of_date || asOfDate || 'today')}): evaluated=${String(agentRes.data.total_evaluated ?? results.length)}, overdue=${String(agentRes.data.overdue_count ?? 0)}, escalated=${String(agentRes.data.escalated_count ?? 0)}`,
    });

    return NextResponse.json({
      as_of_date: agentRes.data.as_of_date,
      total_evaluated: agentRes.data.total_evaluated,
      overdue_count: agentRes.data.overdue_count,
      escalated_count: agentRes.data.escalated_count,
      results,
      cases: listFollowUpCases(db),
      kpis: computeFollowUpKpis(db),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : 'Failed to run overdue sweep',
      },
      { status: 500 }
    );
  }
}
