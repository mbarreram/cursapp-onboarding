# Continuidad financiera — fase 1 (candidato, no desplegar)

## Alcance y contrato

El onboarding externo se destina a cursos que llegan a MiCursoX con contabilidad
anterior, pero todavía sin registros financieros en la plataforma. No utiliza
nombres ni crea alumnos ficticios. Una directiva aprobada prepara un borrador;
solo el Presidente puede confirmar. La fecha de corte es inclusiva, la apertura
es efectiva desde el día siguiente, en Chile. La declaración es única por
curso, no por año: un nuevo año contable de un curso que ya usa MiCursoX
exige **cierre interno**, no otra importación de efectivo.

Los importes se validan como enteros CLP en el servidor; valores desconocidos
se conservan como null, no cero. Por ejemplo:

| Concepto | Ejemplo sintético | Componente de caja de apertura |
|---|---:|---:|
| Caja disponible al corte | $1.250.000 | $1.250.000 |
| Recaudación histórica de gira | $2.400.000 | $0 |
| Deuda histórica declarada | $150.000 | $0 |
| Saldos personales a favor | $50.000 | $0 |
| Cuotas futuras planificadas de gira | 8 × $15.000 por alumno | $0 |

No se escribe en pagos, campañas, rendiciones, gastos, usuarios ni membresías.
El componente de caja es cero mientras el expediente sea borrador. Tras
confirmar, el campo `confirmed_cash_component` es el único componente externo
que podrá incorporar el cálculo de caja existente, con el corte temporal
correcto. **No es el saldo de caja actual ni se incorpora todavía a los
resúmenes actuales.** La recaudación histórica sirve para mostrar contexto y
para reconciliar registros, nunca debe convertirse en ingreso nuevo.

## API candidata

Cada llamada recibe el curso explícito y verifica el rol aprobado real de
auth.uid() en miembros_curso; no confía en HTML, metadata del usuario ni
en almacenamiento local. Las tablas tienen RLS sin políticas de cliente y
privilegios revocados. Las funciones privilegiadas están en continuity_api
(no añadir este esquema a los expuestos por PostgREST); los RPC públicos
son wrappers security invoker, como en guardian_api.

- mx_continuity_prepare(course, request, payload): borrador inmutable,
  idempotente. JSON con cutoff_date, opening_cash, prior_debt y student_credit
  opcionales, y campaign_plans opcional. Cada plan incluye título,
  fecha histórica, meta y recaudo histórico opcionales, si quedan cuotas
  futuras: primera fecha posterior al corte, cantidad, monto y obligatoriedad.
  El servidor devuelve ID, revisión y sus planes con sus IDs. Rehacer un
  borrador exige otra clave de solicitud.
- mx_continuity_confirm(course, opening): solo Presidente; confirma exactamente
  el borrador revisado, no admite importes desde el cliente. Un curso con pagos,
  gastos, rendiciones o campañas existentes se rechaza en preparación y
  confirmación. Una repetición devuelve la misma apertura; dos borradores
  competidores no pueden hacerse efectivos. Se guarda quién y cuándo.
- mx_continuity_allocate(course, opening, request, rows): lote de hasta 500
  asignaciones explícitas a miembros apoderados inscritos, aprobados, con
  alumno identificado, pertenecientes al curso (no a una cuenta de segundo
  apoderado). Una fila por alumno y plan (o fila general sin plan); debe
  declarar deuda, crédito o pago histórico. El pago histórico requiere plan.
  Valores registrados para campañas son parte de los totales de deuda/crédito,
  no una segunda suma. Si los totales originales son conocidos, no se pueden
  sobrepasar; si son desconocidos, la diferencia sigue desconocida.
  Una asignación explícita de cero no equivale a un dato no declarado.
  El curso es bloqueado durante la confirmación y la apertura durante los lotes;
  reintentos idénticos no duplican nada y fallos revierten todo el lote.
- mx_continuity_get(course): solo directiva; apertura confirmada, diferencias
  pendientes, planes y componente de caja.
- mx_continuity_allocations(course, opening, after, limit): revisión paginada
  de asignaciones y actor auditado; no expone nombres ni correos.

## Bloqueos deliberados antes de producción

1. Integrar un único contrato de saldo inicial + movimientos nuevos menos
   egresos, distinguiendo caja contable, liquidaciones Webpay y fondos
   disponibles para retiro. No sumar recaudo histórico ni proyectado.
   Revisar API/RPC de informes, todos los paneles, reportes históricos,
   conciliación, retiros y auditoría. Probar que los cálculos coinciden.
2. Integrar emisión de cuotas futuras a partir de planes y de los mismos
   identificadores canónicos de campaña/miembro; evitar regenerar cuotas
   anteriores al corte, cobrar deuda sin confirmación individual o crear
   pagos históricos ficticios. Las filas del candidato son informativas,
   no obligaciones cobrables ni créditos utilizables. Si una deuda
   anterior se cobra después del corte, ese cobro real sí debe incorporarse
   una sola vez al libro normal con origen trazable.
3. Definir correcciones auditadas (ajuste/reversión, nunca editar/eliminar
   el histórico), cierre interno de año con transferencia del saldo
   calculado por el servidor y período anterior consultable. Mantener
   course_id/miembro_id/historial y campañas plurianuales, no renombrar
   ni migrar datos del piloto mediante este candidato.
4. Añadir el asistente y las pantallas aprobadas, estado claro de borrador
   y revisión de lotes. Validaciones de integración y punta a punta:
   cambio de año, cobros manuales/Transbank, liquidaciones, informes,
   padres vinculados, varios colegios, concurrencia, privacidad,
   sin duplicidad de saldos y rechazos de estados no autorizados.
5. Mantener la migración sin aplicar hasta aprobar la integración. No
   añadir a la UI enlaces a estas RPC ni modificar libros de cursos reales.

## Pruebas

El workflow Financial continuity (isolated) crea PostgreSQL 17 independiente
con datos sintéticos. Comprueba permisos, cero alumnos al inicio,
planes multianuales, integridad de comprobantes/contabilidad existente,
validaciones, concurrencia con dos revisiones y asignaciones simultáneas,
atomicidad de lotes y reintentos. Corre además las pruebas existentes de
finance-core y compatibilidad de informes históricos. No reemplaza la
prueba final con el esquema completo y la pasarela real/sandbox.
