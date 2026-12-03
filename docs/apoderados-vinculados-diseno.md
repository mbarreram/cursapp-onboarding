# Apoderados vinculados — diseño incremental

Diseño inicial del PR #44. El flujo implementado y las pruebas se describen en [Validación de apoderados vinculados](apoderados-vinculados-pruebas.md).

## Evidencia revisada (2026-12-02)
- `miembros_curso` combina usuario, rol, alumno y curso; `pagos.miembro_id` identifica el registro financiero.
- `assets/core.js` crea cuotas por miembro y periodo y busca alumnos por nombre y usuario/email. Crear otro miembro para el mismo alumno puede duplicar cuotas.
- `assets/apoderado.js` selecciona el miembro activo; `webpay-create` valida propietario directo mediante `miembros_curso.usuario_id`.
- RLS actual de pagos permite lectura y actualización al propietario aprobado; revisar privilegios de columnas y triggers antes de ampliar acceso. No extender UPDATE a vinculados.

## Propuesta
Mantener el UUID canónico de miembros_curso y todos los pagos existentes. Incorporar relación de autorización entre usuario y miembro canónico, con unicidad de par, estado, fechas y actor de aprobación. No crear un segundo miembro financiero. El propietario existente conserva su acceso. No vincular automáticamente por nombre, apellido ni correo sin verificar identidad. Propuesta de aprobación por presidente tras invitación y autenticación del destinatario; revocación auditable. No exponer datos personales del otro apoderado innecesariamente. No habilitar escritura directa de vínculos por clientes.

## Etapas
1. Inventariar FK, funciones, políticas, grants, triggers, invitaciones, perfiles, notificaciones y comprobantes; definir permisos y privacidad.
2. Diseñar migración aditiva y pruebas aisladas de autorización, revocación, aislamiento entre cursos y ausencia de duplicados. Sin backfill destructivo.
3. Adaptar selección de perfiles y lectura de cuotas con ID canónico; conservar conteos y generación de campañas. Supabase fuente autoritativa.
4. Adaptar invitaciones y gestión de vínculos. Mantener rol de directiva independiente. Definir activación comercial por usuario antes de cobrar.
5. Revisar integración de pagos y comprobantes, identidad del pagador, notificaciones por usuario y concurrencia; no activar pagos de vinculados hasta validar todos los controles y resolver dependencias del pago múltiple.
6. Pruebas cruzadas de los tres roles, iPhone y desktop; piloto controlado y activación explícita.

## Criterios de aceptación
- Dos cuentas autenticadas autorizadas ven las mismas cuotas del mismo alumno; terceros no acceden.
- Un pago actualiza el mismo registro y no duplica deuda, alumno ni recaudación.
- Revocar vínculo elimina acceso sin borrar historial ni afectar propietario.
- No se modifican registros financieros históricos ni permisos de directiva.
- Las pruebas usan datos sintéticos; ninguna operación de cobro real durante desarrollo.

## Decisiones pendientes
Confirmar flujo de invitación/aprobación, visibilidad de datos personales entre adultos, tratamiento del plan anual y permisos de comprobantes. No se ha implementado ni desplegado el modelo. Mantener independiente de PR #43.
