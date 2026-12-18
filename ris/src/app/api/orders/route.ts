import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb, writeAuditLog } from '@/lib/db';
import { emitHl7Message } from '@/lib/hl7';
import {
  buildProject4OrderPayload,
  getOccupiedSlots,
  getPatientRecentOrders,
  hydrateAiProposalRow,
  proposeScheduleForOrder,
  saveAiProposal,
} from '@/lib/order-access-client';
import { syncOrderToActiveMwl } from '@/lib/pacs-client';
import {
  getOrderWithContextById,
  hydrateOrderRow,
  ORDER_WITH_CONTEXT_SELECT,
} from '@/lib/queries';
import { withFloorTag } from '@/lib/room-floors';
import type {
  AiScheduleProposal,
  Encounter,
  Patient,
  RadiologyOrderWithContext,
} from '@/lib/types';
import { createRadiologyOrder } from '../../../../scripts/crud-operations';

interface ExamInputItem {
  requested_procedure_code?: string;
  requested_procedure_description?: string;
  modality?: string;
  body_site?: string;
  laterality?: string;
  clinical_indication?: string;
  priority?: string;
  order_status?: string;
  contrast_planned?: string;
  scheduled_date_time?: string;
  scheduled_location?: string;
  scheduled_station_ae_title?: string;
  protocol_name?: string;
}

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const search = searchParams.get('search')?.trim() || '';
  const modality = searchParams.get('modality')?.trim() || '';
  const priority = searchParams.get('priority')?.trim() || '';
  const status = searchParams.get('status')?.trim() || '';
  const facility = searchParams.get('facility')?.trim() || '';
  const pacsTier = searchParams.get('pacsTier')?.trim() || '';

  const db = getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (search) {
    const like = `%${search}%`;
    conditions.push(
      `(o.record_id LIKE ? OR o.accession_number LIKE ? OR o.mrn LIKE ? OR p.legal_family_name LIKE ? OR p.legal_given_name LIKE ? OR (p.legal_given_name || ' ' || p.legal_family_name) LIKE ? OR o.requested_procedure_description LIKE ? OR o.clinical_indication LIKE ?)`
    );
    params.push(like, like, like, like, like, like, like, like);
  }
  if (modality && modality !== 'ALL') {
    conditions.push('o.modality = ?');
    params.push(modality);
  }
  if (priority && priority !== 'ALL') {
    conditions.push('o.priority = ?');
    params.push(priority);
  }
  if (status && status !== 'ALL') {
    conditions.push('o.order_status = ?');
    params.push(status);
  }
  if (facility && facility !== 'ALL') {
    conditions.push('(e.facility_code = ? OR e.facility_name = ?)');
    params.push(facility, facility);
  }
  if (pacsTier && pacsTier !== 'ALL') {
    conditions.push('o.pacs_tier = ?');
    params.push(pacsTier);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `${ORDER_WITH_CONTEXT_SELECT} ${whereClause} ORDER BY o.order_date_time DESC, o.rowid DESC`
    )
    .all(...params) as Parameters<typeof hydrateOrderRow>[0][];

  return NextResponse.json({
    orders: rows.map(hydrateOrderRow),
    total: rows.length,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'DOCTOR']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as ExamInputItem & {
      mrn?: string;
      encounter_id?: string;
      facility_code?: string;
      facility_name?: string;
      allergy_status?: string;
      contrast_reaction_history?: string;
      pregnancy_screening_status?: string;
      accessibility_needs?: string;
      transport_mode?: string;
      exams?: ExamInputItem[];
    };

    const mrn = body.mrn?.trim();
    if (!mrn) {
      return NextResponse.json({ error: 'mrn is required' }, { status: 400 });
    }

    const rawExams: ExamInputItem[] =
      Array.isArray(body.exams) && body.exams.length > 0
        ? body.exams
        : [
            {
              requested_procedure_code: body.requested_procedure_code,
              requested_procedure_description:
                body.requested_procedure_description,
              modality: body.modality,
              body_site: body.body_site,
              laterality: body.laterality,
              clinical_indication: body.clinical_indication,
              priority: body.priority,
              order_status: body.order_status,
              contrast_planned: body.contrast_planned,
              scheduled_date_time: body.scheduled_date_time,
              scheduled_location: body.scheduled_location,
              scheduled_station_ae_title: body.scheduled_station_ae_title,
              protocol_name: body.protocol_name,
            },
          ];

    for (let i = 0; i < rawExams.length; i++) {
      const ex = rawExams[i];
      if (!ex.modality?.trim() || !ex.requested_procedure_description?.trim()) {
        return NextResponse.json(
          {
            error: `Exam #${i + 1}: modality and requested_procedure_description are required`,
          },
          { status: 400 }
        );
      }
    }

    const db = getDb();
    const patient = db
      .prepare('SELECT * FROM patients WHERE mrn = ?')
      .get(mrn) as Patient | undefined;

    if (!patient) {
      return NextResponse.json(
        { error: `Patient with MRN ${mrn} not found` },
        { status: 404 }
      );
    }

    // Reuse existing encounter for this MRN if not explicitly provided
    let sharedEncounterId = body.encounter_id?.trim() || undefined;
    if (!sharedEncounterId) {
      const existingEnc = db
        .prepare(
          'SELECT encounter_id FROM encounters WHERE mrn = ? ORDER BY encounter_start DESC LIMIT 1'
        )
        .get(patient.mrn) as { encounter_id: string } | undefined;
      if (existingEnc) {
        sharedEncounterId = existingEnc.encounter_id;
      }
    }

    // Check for non-blocking similar active exam warnings (same MRN + modality + body_site)
    const existingActiveOrders = db
      .prepare(
        `SELECT record_id, accession_number, modality, body_site, order_status
         FROM radiology_orders
         WHERE mrn = ? AND order_status != 'Cancelled'`
      )
      .all(patient.mrn) as Array<{
      record_id: string;
      accession_number: string;
      modality: string;
      body_site: string | null;
      order_status: string;
    }>;

    const similarActiveWarnings: string[] = [];
    const batchSeen: Array<{ modality: string; bodySite: string; idx: number }> =
      [];
    rawExams.forEach((ex, idx) => {
      const mod = ex.modality!.trim().toUpperCase();
      const site = (ex.body_site || '').trim().toLowerCase();
      if (site && site !== 'unspecified') {
        const activeMatch = existingActiveOrders.find(
          (o) =>
            o.modality.toUpperCase() === mod &&
            (o.body_site || '').trim().toLowerCase() === site
        );
        if (activeMatch) {
          similarActiveWarnings.push(
            `Exam #${idx + 1} (${mod} ${ex.body_site}) matches existing active order ${activeMatch.accession_number} (${activeMatch.order_status}).`
          );
        }
        const batchMatch = batchSeen.find(
          (b) => b.modality === mod && b.bodySite === site
        );
        if (batchMatch) {
          similarActiveWarnings.push(
            `Exam #${idx + 1} (${mod} ${ex.body_site}) duplicates Exam #${batchMatch.idx + 1} in this batch.`
          );
        }
      }
      batchSeen.push({ modality: mod, bodySite: site, idx });
    });

    const createdOrders: ReturnType<typeof createRadiologyOrder>[] = [];
    const hydratedOrders: RadiologyOrderWithContext[] = [];
    const mwlSyncs: Array<Awaited<ReturnType<typeof syncOrderToActiveMwl>>> = [];

    for (const ex of rawExams) {
      const mod = ex.modality!.trim().toUpperCase();
      const scheduledDateTime = ex.scheduled_date_time?.trim() || null;
      const orderStatus =
        ex.order_status ||
        body.order_status ||
        (scheduledDateTime ? 'Scheduled' : 'Ordered');
      const created = createRadiologyOrder(
        {
          mrn: patient.mrn,
          encounter_id: sharedEncounterId,
          facility_code: body.facility_code,
          facility_name: body.facility_name,
          requested_procedure_code: ex.requested_procedure_code,
          requested_procedure_description:
            ex.requested_procedure_description!.trim(),
          modality: mod,
          body_site: ex.body_site,
          laterality: ex.laterality,
          clinical_indication: ex.clinical_indication,
          priority: ex.priority || body.priority || 'Routine',
          order_status: orderStatus,
          ordering_provider_id: auth.user.provider_or_tech_id || 'PRV-4410',
          ordering_provider_name: auth.user.full_name,
          contrast_planned: ex.contrast_planned || 'N',
          allergy_status: body.allergy_status,
          contrast_reaction_history: body.contrast_reaction_history,
          pregnancy_screening_status: body.pregnancy_screening_status,
          accessibility_needs: body.accessibility_needs,
          transport_mode: body.transport_mode,
          scheduled_date_time: scheduledDateTime,
          scheduled_location: ex.scheduled_location?.trim()
            ? withFloorTag(ex.scheduled_location.trim())
            : withFloorTag(`${mod} Suite 1`),
          scheduled_station_ae_title: ex.scheduled_station_ae_title,
          protocol_name: ex.protocol_name,
          actor_username: auth.user.username,
        },
        db
      );

      if (!sharedEncounterId) {
        sharedEncounterId = created.encounter_id;
      }

      emitHl7Message(db, {
        type: 'ORM^O01',
        order: created,
        patient,
        actorUsername: auth.user.username,
      });

      const mwlSync = await syncOrderToActiveMwl(created, patient);
      writeAuditLog(db, {
        event_type: mwlSync.synced ? 'MWL_SYNC_PUSHED' : 'MWL_SYNC_OFFLINE',
        actor_username: auth.user.username,
        record_id: created.record_id,
        accession_number: created.accession_number,
        study_instance_uid: created.study_instance_uid,
        target_tier: 'ACTIVE',
        details: mwlSync.message,
      });

      createdOrders.push(created);
      mwlSyncs.push(mwlSync);
      const hydrated = getOrderWithContextById(created.record_id);
      if (hydrated) hydratedOrders.push(hydrated);
    }

    // Non-blocking Project 4 AI scheduling proposals for unscheduled ('Ordered') orders
    const aiProposals: AiScheduleProposal[] = [];
    const occupiedSlots = getOccupiedSlots(db);

    for (let i = 0; i < createdOrders.length; i++) {
      const created = createdOrders[i];
      const hydrated = hydratedOrders[i];
      if (created.order_status !== 'Ordered') continue;
      try {
        const encounter = db
          .prepare('SELECT * FROM encounters WHERE encounter_id = ? LIMIT 1')
          .get(created.encounter_id) as Encounter | undefined;
        const result = await proposeScheduleForOrder({
          order: buildProject4OrderPayload(created, patient, encounter),
          occupied_slots: occupiedSlots,
          patient_recent_orders: getPatientRecentOrders(
            db,
            created.mrn,
            created.record_id
          ),
        });
        if (result.ok && result.proposal) {
          const saved = saveAiProposal(db, created, result.proposal);
          occupiedSlots.push({
            date: saved.proposed_date,
            time: saved.proposed_time.slice(0, 5),
            room: withFloorTag(saved.proposed_room),
            ae_title: saved.proposed_ae_title,
          });
          writeAuditLog(db, {
            event_type: 'AI_SCHEDULE_PROPOSED',
            actor_username: auth.user.username,
            record_id: created.record_id,
            accession_number: created.accession_number,
            study_instance_uid: created.study_instance_uid,
            details: `Auto-proposed AI slot ${saved.proposed_date} ${saved.proposed_time} in ${saved.proposed_room} (${saved.proposed_ae_title}) on order creation`,
          });
          aiProposals.push(hydrateAiProposalRow(saved, hydrated ?? undefined));
        }
      } catch {
        // Order creation must still succeed if Project 4 (:8090) is offline or fails
      }
    }

    return NextResponse.json(
      {
        order: hydratedOrders[0] ?? null,
        orders: hydratedOrders,
        mwlSync: mwlSyncs[0] ?? null,
        mwlSyncs,
        aiProposal: aiProposals[0] ?? null,
        aiProposals,
        similarActiveWarnings,
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to create order' },
      { status: 500 }
    );
  }
}
