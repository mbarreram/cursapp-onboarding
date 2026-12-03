-- Synthetic imported students in separate schools, each with a canonical historical ledger.
insert into public.miembros_curso(id,curso_id,rol,estado,nombre_alumno,nombre_apoderado,email) values
  (test_id(34),test_id(21),'apoderado','aprobado','Matías Sintético Importado','Persona de contacto anterior','contacto@example.test'),
  (test_id(35),test_id(23),'apoderado','pendiente','Elías Sintético Importado',null,null);
insert into public.campanas(id,curso_id,titulo,monto,goal_total,obligatoria,fecha_vencimiento)
values (test_id(54),test_id(21),'Cuota histórica pendiente',2700,2700,false,'2025-04-30');
insert into public.pagos(id,miembro_id,curso_id,campana_id,periodo,fecha_vencimiento,estado,monto,monto_pagado,paid_at) values
  (test_id(64),test_id(34),test_id(21),test_id(51),'2025-03','2025-03-31','pagado',5300,5300,'2025-03-15T12:00:00Z'),
  (test_id(65),test_id(34),test_id(21),test_id(54),'2025-04','2025-04-30','pendiente',2700,0,null),
  (test_id(66),test_id(35),test_id(23),test_id(53),'2025-03','2025-03-31','conciliado',1900,1900,'2025-03-14T12:00:00Z');
