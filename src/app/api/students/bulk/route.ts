import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { requireUser, clientIp } from '@/lib/auth/session';
import { writeAudit } from '@/lib/audit';
import { StudentFormSchema } from '@/lib/validation/schemas';

const MAX_ROWS = 5000;

export async function POST(request: NextRequest) {
  const auth = await requireUser('manageStudents');
  if (!auth.ok) return auth.response;
  try {
    const body = await request.json().catch(() => null);
    const { students: rawStudents, vehicles } = body || {};

    if (!Array.isArray(rawStudents) || rawStudents.length === 0) {
      return NextResponse.json(
        { error: 'No valid student records received.' },
        { status: 400 }
      );
    }
    if (rawStudents.length > MAX_ROWS) {
      return NextResponse.json({ error: `Too many rows (max ${MAX_ROWS} per upload).` }, { status: 413 });
    }

    // Server-side validation: never trust client-parsed spreadsheet rows.
    // Only whitelisted columns reach the database; duplicates inside the file are collapsed.
    const rowErrors: Array<{ row: number; student_number?: string; errors: Record<string, string[] | undefined> }> = [];
    const byNumber = new Map<string, any>();
    rawStudents.forEach((raw: any, idx: number) => {
      const parsed = StudentFormSchema.safeParse(raw);
      if (!parsed.success) {
        rowErrors.push({ row: idx + 1, student_number: raw?.student_number, errors: parsed.error.flatten().fieldErrors });
        return;
      }
      const d = parsed.data;
      byNumber.set(d.student_number, {
        student_number: d.student_number,
        first_name: d.first_name,
        middle_name: d.middle_name ?? null,
        last_name: d.last_name,
        person_type: d.person_type,
        department: d.department ?? null,
        course: d.course ?? null,
        year_level: d.year_level ?? null,
        section: d.section ?? null,
        contact_number: d.contact_number ?? null,
        rfid_uid: d.rfid_uid || null,
        qr_code: d.qr_code || null,
        status: d.status,
      });
    });
    if (rowErrors.length > 0) {
      return NextResponse.json(
        {
          error: `${rowErrors.length} row(s) failed server validation; nothing was imported. First problem — row ${rowErrors[0].row} (${rowErrors[0].student_number ?? 'no ID'}): ${Object.entries(rowErrors[0].errors).map(([k, v]) => `${k}: ${(v || []).join(', ')}`).join('; ')}`,
          rowErrors: rowErrors.slice(0, 50),
        },
        { status: 400 }
      );
    }
    const students = Array.from(byNumber.values());

    const supabase = getAdminClient();

    // 1. Upsert students in batches of 50
    const BATCH_SIZE = 50;
    const upsertedStudents: { id: string; student_number: string }[] = [];

    for (let i = 0; i < students.length; i += BATCH_SIZE) {
      const chunk = students.slice(i, i + BATCH_SIZE);
      const { data, error } = await supabase
        .from('students')
        .upsert(chunk, { onConflict: 'student_number' })
        .select('id, student_number');

      if (error) {
        console.error('[BULK_UPLOAD_STUDENTS_ERROR]', error);
        return NextResponse.json(
          { error: `Database Error (Students): ${error.message}` },
          { status: 500 }
        );
      }

      if (data) {
        upsertedStudents.push(...data);
      }
    }

    // 2. Auto-link and upsert vehicles if provided
    let upsertedVehiclesCount = 0;
    if (Array.isArray(vehicles) && vehicles.length > 0 && upsertedStudents.length > 0) {
      const vehiclePayload: any[] = [];

      for (const v of vehicles) {
        const matched = upsertedStudents.find(
          (s) => s.student_number === v.student_number
        );
        if (matched?.id && v.plate_number) {
          vehiclePayload.push({
            student_id: matched.id,
            plate_number: v.plate_number.toUpperCase().trim(),
            brand_model: v.vehicle_model?.trim() || 'Campus Vehicle',
            vehicle_type: v.vehicle_type || 'motorcycle',
            is_active: true,
          });
        }
      }

      if (vehiclePayload.length > 0) {
        const { error: vehicleError } = await supabase
          .from('vehicles')
          .upsert(vehiclePayload, { onConflict: 'plate_number' });

        if (vehicleError) {
          console.warn('[BULK_UPLOAD_VEHICLES_WARN]', vehicleError.message);
        } else {
          upsertedVehiclesCount = vehiclePayload.length;
        }
      }
    }

    await writeAudit(auth.ctx, {
      action: 'students.bulk_import',
      targetType: 'student',
      details: { students: upsertedStudents.length, vehicles: upsertedVehiclesCount },
      ip: clientIp(request),
    });

    return NextResponse.json({
      success: true,
      studentsCount: upsertedStudents.length,
      vehiclesCount: upsertedVehiclesCount,
    });
  } catch (err: any) {
    console.error('[BULK_UPLOAD_SERVER_ERROR]', err);
    return NextResponse.json(
      { error: err?.message || 'Server error during bulk upload.' },
      { status: 500 }
    );
  }
}
