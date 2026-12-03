begin;

create function private.mx_guardian_linked_course(p_course uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.mx_guardian_students() s
    where s.course_id = p_course and not s.is_primary);
$$;
revoke all on function private.mx_guardian_linked_course(uuid) from public, anon, authenticated;
grant execute on function private.mx_guardian_linked_course(uuid) to authenticated;

create policy guardian_link_campaign_select on public.campanas for select to authenticated
  using (private.mx_guardian_linked_course(curso_id));
create policy guardian_link_notice_select on public.avisos_curso for select to authenticated
  using (visible and (expira_en is null or expira_en >= now()) and private.mx_guardian_linked_course(curso_id));

create policy guardian_link_board_select on public.curso_pizarron_posts for select to authenticated
  using (activo and private.mx_guardian_linked_course(curso_id));
create policy guardian_link_board_item_select on public.curso_pizarron_colaboraciones for select to authenticated
  using (private.mx_guardian_linked_course(curso_id) and exists (
    select 1 from public.curso_pizarron_posts p
    where p.id = post_id and p.curso_id = curso_pizarron_colaboraciones.curso_id and p.activo
  ));

create function guardian_api.mx_guardian_dashboard_students()
returns table(member_id uuid, student_name text, course_name text, school_name text,
  is_primary boolean, course_id uuid, course_key text, level text, letter text, school_year integer)
language sql stable security definer set search_path = '' as $$
  select a.member_id, a.student_name, a.course_name, a.school_name, a.is_primary,
    c.id, c.course_key, c.nivel, c.letra, c.anio
  from guardian_api.mx_guardian_student_list() a
  join public.miembros_curso m on m.id = a.member_id
  join public.cursos c on c.id = m.curso_id
  order by a.student_name, a.school_name, a.course_name, a.member_id;
$$;

create function public.mx_guardian_dashboard_students()
returns table(member_id uuid, student_name text, course_name text, school_name text,
  is_primary boolean, course_id uuid, course_key text, level text, letter text, school_year integer)
language sql stable security invoker set search_path = '' as $$
  select * from guardian_api.mx_guardian_dashboard_students();
$$;

create function guardian_api.mx_guardian_dashboard_payments(p_member uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare course uuid := private.mx_guardian_student_course(p_member);
begin
  -- The linked guardian can read the receipt facts needed by the dashboard.
  -- Keep uploaded bank documents, personal identifiers and commission data private.
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', p.id, 'miembro_id', p.miembro_id, 'curso_id', p.curso_id, 'campana_id', p.campana_id,
    'monto', p.monto, 'monto_pagado', p.monto_pagado, 'estado', p.estado,
    'fecha_vencimiento', p.fecha_vencimiento, 'periodo', p.periodo,
    'metodo_pago', p.metodo_pago, 'created_at', p.created_at, 'paid_at', p.paid_at,
    'conciliacion_estado', p.conciliacion_estado, 'canal_recaudacion', p.canal_recaudacion
  ) order by p.created_at desc, p.id)
  from public.pagos p where p.miembro_id = p_member and p.curso_id = course
    and p.estado <> 'anulado'), '[]'::jsonb);
end;
$$;

create function public.mx_guardian_dashboard_payments(p_member uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select guardian_api.mx_guardian_dashboard_payments(p_member);
$$;

revoke all on function guardian_api.mx_guardian_dashboard_students(), public.mx_guardian_dashboard_students(),
  guardian_api.mx_guardian_dashboard_payments(uuid), public.mx_guardian_dashboard_payments(uuid)
  from public, anon, authenticated;
grant execute on function guardian_api.mx_guardian_dashboard_students(), public.mx_guardian_dashboard_students(),
  guardian_api.mx_guardian_dashboard_payments(uuid), public.mx_guardian_dashboard_payments(uuid)
  to authenticated;

-- Existing published summaries continue through their established endpoint.
create or replace function public.get_my_published_reports(p_curso_id uuid)
returns setof public.informes
language sql security definer set search_path = '' as $$
  select i.*
  from public.informes i
  where i.curso_id = p_curso_id and i.publicado and private.is_course_member(p_curso_id)
  union all
  select (jsonb_populate_record(i, jsonb_build_object('metadata', '{}'::jsonb, 'creado_por', null, 'contenido',
    jsonb_build_object('recaudadoCurso', safe.item->'income', 'gastadoCurso', safe.item->'expenses',
      'disponibleCurso', safe.item->'balance', 'pendienteCurso', safe.item->'pending')::text))).*
  from (select s.member_id from private.mx_guardian_students() s
    where s.course_id = p_curso_id and not s.is_primary limit 1) linked
  cross join lateral jsonb_array_elements(guardian_api.mx_guardian_student_overview(linked.member_id)->'reports') safe(item)
  join public.informes i on i.id = (safe.item->>'id')::uuid
  where not private.is_course_member(p_curso_id)
  order by publicado_at desc nulls last, actualizado_at desc nulls last, created_at desc;
$$;
revoke all on function public.get_my_published_reports(uuid) from public, anon;
grant execute on function public.get_my_published_reports(uuid) to authenticated;

commit;
