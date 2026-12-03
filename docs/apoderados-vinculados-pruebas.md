# Validación de apoderados vinculados

Desde **Administrar vínculos**, el Presidente puede invitar al apoderado principal de un alumno habilitado que aún no tenga cuenta asociada. La aceptación vincula la cuenta al registro original. Con un principal aprobado, se habilita la invitación secundaria. MiCursoX envía un enlace de un solo uso al correo indicado. El enlace vence a las 48 horas y se puede cancelar mientras está pendiente. El vínculo secundario activo se puede revocar individualmente. Una cuenta nueva puede registrarse desde el enlace. Si Auth pide confirmar el registro, debe volver al enlace original tras confirmarlo.

**Mis alumnos** muestra las membresías principales y vinculadas de la cuenta. Cada consulta se limita al alumno seleccionado y devuelve las cuotas canónicas y sus estados, los avisos vigentes, los resúmenes de informes publicados y las notificaciones de esas publicaciones y pagos. El estado de lectura pertenece a cada cuenta. La vista compartida es de consulta. La operación de pagos y la conciliación continúan en los paneles existentes.

## PostgreSQL desechable

En una base PostgreSQL 17 vacía, ejecutar desde la raíz del repositorio.

```sh
psql "$GUARDIAN_TEST_DB_URL" -v ON_ERROR_STOP=1 -f tests/apoderados-vinculados-isolated.sql
psql "$GUARDIAN_TEST_DB_URL" -v ON_ERROR_STOP=1 -f tests/guardian-flow.sql -f tests/guardian-primary-flow.sql
```

Estas pruebas cargan las migraciones de producción, comparan todos los campos de pagos y campañas de los alumnos importados y verifican los permisos de Presidente, Tesorero y Apoderado, la aceptación con el correo confirmado, la expiración, la cancelación, la revocación individual, el alcance por alumno y la conservación de las obligaciones y recaudaciones.

## Chromium con Auth, PostgREST y un buzón desechable

Usar otra base desechable con Supabase Auth, PostgREST y Mailpit. Servir la función `guardian-invitation` con `GUARDIAN_APP_ORIGIN` igual al origen del sitio de pruebas y `GUARDIAN_MAIL_ENDPOINT` apuntando a un adaptador local que entregue el mensaje de Resend a Mailpit. Habilitar el registro con confirmación por correo en Auth y usar Mailpit como SMTP. Cargar los perfiles sintéticos después de que Auth haya creado su esquema.

```sh
psql "$GUARDIAN_TEST_DB_URL" -v ON_ERROR_STOP=1 \
  -v guardian_real_auth=true -v guardian_password="$GUARDIAN_TEST_PASSWORD" \
  -f tests/guardian-flow-fixture.sql \
  -f supabase/migrations/20260715141353_fix_authenticated_login_rls.sql \
  -f supabase/migrations/20260717173000_fix_payment_roles_and_notifications.sql \
  -f supabase/migrations/20261203123559_apoderados_vinculados.sql \
  -f supabase/migrations/20261203131058_apoderado_principal_importado.sql \
  -f tests/guardian-primary-fixture.sql
```

Servir una copia local del sitio con la URL y clave anónima de la API aislada en `assets/supabase-config.js`. La copia puede compartir origen con la API mediante un proxy para `/auth/v1/`, `/rest/v1/` y `/functions/v1/`. Indicar la URL del sitio en `GUARDIAN_TEST_URL`, la URL HTTP de Mailpit en `GUARDIAN_TEST_MAIL_URL` y la contraseña de la fixture en `GUARDIAN_TEST_PASSWORD`. `GUARDIAN_TEST_CHROMIUM` permite usar un ejecutable Chromium instalado.

```sh
node tests/guardian-flow.e2e.cjs
```

La prueba incluye el correo de invitación, el correo de confirmación de una cuenta nueva, aceptación con una cuenta existente, tres colegios en una cuenta, comparación de cobros, informes, avisos, lectura individual de notificaciones, una cuenta sin permiso y revocación. También prueba la aceptación simultánea de una misma invitación principal, el buscador sin tildes y el botón general de invitación. Para repetir la prueba con confirmación automática de Auth, reconstruir la fixture y ejecutar con `GUARDIAN_TEST_AUTOCONFIRM=true`.
