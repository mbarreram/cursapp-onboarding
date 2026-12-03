# Validación de apoderados vinculados

El menú Presidente abre **Apoderados vinculados**. Al seleccionar un alumno se puede generar un enlace de un solo uso, copiarlo o abrir el correo con el mensaje preparado. El enlace vence a las 48 horas. Mientras esté pendiente se puede cancelar. Una vez aceptado se puede revocar el vínculo individual. Una cuenta nueva confirma primero su correo en Supabase Auth y regresa al enlace de invitación.

**Mis alumnos** muestra las membresías principales y vinculadas de la cuenta. Cada consulta se limita al alumno seleccionado y devuelve las cuotas canónicas y sus estados, los avisos vigentes, los resúmenes de informes publicados y las notificaciones de esas publicaciones y pagos. El estado de lectura pertenece a cada cuenta. La vista compartida es de consulta. La operación de pagos y la conciliación continúan en los paneles existentes.

## PostgreSQL desechable

En una base PostgreSQL 17 vacía, ejecutar desde la raíz del repositorio.

```sh
psql "$GUARDIAN_TEST_DB_URL" -v ON_ERROR_STOP=1 -f tests/apoderados-vinculados-isolated.sql
psql "$GUARDIAN_TEST_DB_URL" -v ON_ERROR_STOP=1 -f tests/guardian-flow.sql
```

La segunda prueba carga la migración de producción y verifica los permisos de Presidente, Tesorero y Apoderado, la aceptación con el correo confirmado, la expiración, la cancelación, la revocación individual, el alcance por alumno y la conservación de las obligaciones y recaudaciones.

## Chromium con Auth, PostgREST y un buzón desechable

Usar otra base desechable con Supabase Auth, PostgREST y Mailpit. Habilitar el registro con confirmación por correo en Auth y usar Mailpit como SMTP. Cargar los perfiles sintéticos después de que Auth haya creado su esquema.

```sh
psql "$GUARDIAN_TEST_DB_URL" -v ON_ERROR_STOP=1 \
  -v guardian_real_auth=true -v guardian_password="$GUARDIAN_TEST_PASSWORD" \
  -f tests/guardian-flow-fixture.sql \
  -f supabase/migrations/20260715141353_fix_authenticated_login_rls.sql \
  -f supabase/migrations/20260717173000_fix_payment_roles_and_notifications.sql \
  -f supabase/migrations/20261203121031_apoderados_vinculados.sql
```

Servir una copia local del sitio con la URL y clave anónima de la API aislada en `assets/supabase-config.js`. La copia puede compartir origen con la API mediante un proxy para `/auth/v1/` y `/rest/v1/`. Indicar la URL del sitio en `GUARDIAN_TEST_URL`, la URL HTTP de Mailpit en `GUARDIAN_TEST_MAIL_URL` y la contraseña de la fixture en `GUARDIAN_TEST_PASSWORD`. `GUARDIAN_TEST_CHROMIUM` permite usar un ejecutable Chromium instalado.

```sh
node tests/guardian-flow.e2e.cjs
```

La prueba incluye el correo de confirmación de una cuenta nueva, aceptación con una cuenta existente, tres colegios en una cuenta, comparación de cobros, informes, avisos, lectura individual de notificaciones, una cuenta sin permiso y revocación. Reiniciar la fixture para repetir la prueba de registro con el mismo correo.
