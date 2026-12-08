import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { StudentFormSchema } from '@/lib/validation/schemas';
import { isValidUUID } from '@/lib/utils';
import { requireUser, clientIp } from '@/lib/auth/session';
import { hasPermission } from '@/lib/auth/roles';
import { writeAudit } from '@/lib/audit';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

function dbError(error: { code?: string; message: string }, fallback = 500) {
  if (error.code === '23505') {
    return NextResponse.json(
      { error: 'A record with the same ID number, RFID, QR code or plate number already exists.' },
      { status: 409 }
    );
  }
  return NextResponse.json({ error: error.message }, { status: fallback });
}

export async function GET() {
  const auth = await requireUser('viewStudents');
  if (!auth.ok) return auth.response;
  try {
    const supabase = getAdminClient();
    const { data, error } = await supabase
      .from('students')
      .select('*, vehicles(*)')
      .order('created_at', { ascending: false });

    if (error) {
      console.error('[GET_STUDENTS_ERROR]', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(
      { success: true, data: data || [] },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0',
        },
      }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Server error' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireUser('manageVisitors');
  if (!auth.ok) return auth.response;
  const canManageAll = hasPermission(auth.ctx.role, 'manageStudents');
  try {
    const json = await request.json().catch(() => null);
    if (!json || typeof json !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    const { id, vehicle, delete_vehicle_id, ...dataToValidate } = json;

    const validationResult = StudentFormSchema.safeParse(dataToValidate);
    if (!validationResult.success) {
      return NextResponse.json(
        {
          error: 'Validation Error',
          details: validationResult.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const validData = validationResult.data;
    const supabase = getAdminClient();

    // Guards may only register/update visitor passes.
    if (!canManageAll && validData.person_type !== 'visitor') {
      return NextResponse.json(
        { error: 'Your role can only register or update visitor passes.' },
        { status: 403 }
      );
    }

    const payload = {
      student_number: validData.student_number,
      first_name: validData.first_name,
      middle_name: validData.middle_name,
      last_name: validData.last_name,
      person_type: validData.person_type,
      department: validData.department,
      course: validData.course,
      year_level: validData.year_level,
      section: validData.section,
      contact_number: validData.contact_number,
      rfid_uid: validData.rfid_uid,
      qr_code: validData.qr_code,
      status: validData.status,
    };

    let savedStudent: any = null;

    if (!canManageAll) {
      const lookup = id && isValidUUID(id)
        ? supabase.from('students').select('person_type').eq('id', id)
        : supabase.from('students').select('person_type').eq('student_number', payload.student_number);
      const { data: existingRow } = await lookup.maybeSingle();
      if (existingRow && existingRow.person_type !== 'visitor') {
        return NextResponse.json(
          { error: 'Your role cannot modify non-visitor records.' },
          { status: 403 }
        );
      }
    }

    if (id && isValidUUID(id)) {
      const { data, error } = await supabase
        .from('students')
        .update(payload)
        .eq('id', id)
        .select()
        .single();

      if (error) {
        console.error('[STUDENT_UPDATE_ERROR]', error);
        return dbError(error);
      }
      savedStudent = data;
    } else {
      // Check existing by student_number
      const { data: existing } = await supabase
        .from('students')
        .select('id')
        .eq('student_number', payload.student_number)
        .maybeSingle();

      if (existing?.id) {
        const { data, error } = await supabase
          .from('students')
          .update(payload)
          .eq('id', existing.id)
          .select()
          .single();

        if (error) {
          console.error('[STUDENT_UPDATE_BY_NUM_ERROR]', error);
          return dbError(error);
        }
        savedStudent = data;
      } else {
        const { data, error } = await supabase
          .from('students')
          .insert(payload)
          .select()
          .single();

        if (error) {
          console.error('[STUDENT_INSERT_ERROR]', error);
          return dbError(error);
        }
        savedStudent = data;
      }
    }

    // Handle Vehicle pass if provided or requested to delete
    if (savedStudent?.id) {
      if (delete_vehicle_id && isValidUUID(delete_vehicle_id)) {
        // Only delete a vehicle that belongs to this person
        const { error: delErr } = await supabase
          .from('vehicles')
          .delete()
          .eq('id', delete_vehicle_id)
          .eq('student_id', savedStudent.id);
        if (delErr) return dbError(delErr);
      }

      if (vehicle && vehicle.plate_number && vehicle.plate_number.trim()) {
        const vehiclePayload = {
          student_id: savedStudent.id,
          plate_number: vehicle.plate_number.toUpperCase().trim(),
          brand_model: (vehicle.brand_model || 'Unspecified').trim(),
          vehicle_type: vehicle.vehicle_type || 'motorcycle',
          color: vehicle.color ? vehicle.color.trim() : null,
          is_active: true,
        };

        if (vehicle.id && isValidUUID(vehicle.id)) {
          const { error: vErr } = await supabase
            .from('vehicles')
            .update(vehiclePayload)
            .eq('id', vehicle.id)
            .eq('student_id', savedStudent.id);
          if (vErr) return dbError(vErr);
        } else {
          // Refuse to silently re-assign a plate that is registered to someone else
          const { data: plateOwner } = await supabase
            .from('vehicles')
            .select('student_id')
            .eq('plate_number', vehiclePayload.plate_number)
            .maybeSingle();
          if (plateOwner && plateOwner.student_id !== savedStudent.id) {
            return NextResponse.json(
              { error: `Plate ${vehiclePayload.plate_number} is already registered to another person.` },
              { status: 409 }
            );
          }
          const { error: vErr } = await supabase
            .from('vehicles')
            .upsert(vehiclePayload, { onConflict: 'plate_number' });
          if (vErr) return dbError(vErr);
        }
      }
    }

    // Return the updated student record with vehicles
    const { data: fullRecord } = await supabase
      .from('students')
      .select('*, vehicles(*)')
      .eq('id', savedStudent.id)
      .single();

    return NextResponse.json({ success: true, data: fullRecord || savedStudent });
  } catch (err: any) {
    console.error('[STUDENT_API_ERROR]', err);
    return NextResponse.json(
      { error: err?.message || 'Server error' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireUser('deleteStudents');
  if (!auth.ok) return auth.response;
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'ID is required' }, { status: 400 });
    }

    const supabase = getAdminClient();

    // Check if valid UUID or student_number
    if (isValidUUID(id)) {
      const { error } = await supabase.from('students').delete().eq('id', id);
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
    } else {
      const { error } = await supabase.from('students').delete().eq('student_number', id);
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
    }

    await writeAudit(auth.ctx, {
      action: 'student.delete',
      targetType: 'student',
      targetId: id,
      ip: clientIp(request),
    });
    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Server error' }, { status: 500 });
  }
}
