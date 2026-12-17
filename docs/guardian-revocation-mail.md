# Correo de desvinculación de apoderados
La revocación existente deja un evento privado transaccional por vínculo. Solo se encolan nuevas revocaciones; no se vuelve a notificar a quienes fueron desvinculados antes de la migración. Los datos financieros y la autorización existente no cambian.

## Despliegue
1. Desplegar `guardian-revocation-mail` con verificación JWT de gateway desactivada: la función solo admite tokens efímeros de un solo uso generados por PostgreSQL y solo puede reclamar eventos mediante service_role. Nunca acepta destinatarios del cliente.
2. Aplicar `20261217150324_guardian_revocation_mail.sql` (versión registrada en producción).
3. Activar una tarea por minuto en el proyecto objetivo, usando su URL oficial (reemplazar PROJECT_REF en el ejemplo):
```sql
select cron.schedule('mx-guardian-revocation-email','* * * * *',
  $$select private.mx_guardian_dispatch_revocation_mail('https://PROJECT_REF.supabase.co/functions/v1/guardian-revocation-mail');$$);
```
4. Verificar la tarea y la cola. No enviar correos reales en CI. `accepted` indica aceptación por Resend, no garantiza que el destinatario recibió o abrió el correo. Reintentos transitorios acotados, idempotencia por link_id, sin restaurar el acceso.
5. Para detener futuros envíos sin restituir vínculos, desactivar la tarea cron; no eliminar el registro de revocación.

## Pruebas
`node --experimental-strip-types --test tests/guardian-header.test.cjs tests/guardian-revocation-mail.test.cjs` utiliza dobles sintéticos de cuenta y proveedor, sin acceso a datos reales. La prueba SQL es la última etapa del workflow Apoderados vinculados y comprueba los permisos, la cola y la conservación del ledger. 
