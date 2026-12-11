# Validación de apoderados vinculados

Desde **Administrar vínculos**, el Presidente puede invitar al apoderado principal de un alumno habilitado que aún no tenga cuenta asociada. La aceptación vincula la cuenta al registro original. Con un principal aprobado, se habilita la invitación secundaria. MiCursoX envía un enlace de un solo uso al correo indicado. El enlace vence a las 48 horas y se puede cancelar mientras está pendiente. El vínculo secundario activo se puede revocar individualmente. Una cuenta nueva puede registrarse desde el enlace. Si Auth pide confirmar el registro, el enlace de confirmación vuelve automáticamente a la aceptación cuando se abre en el mismo perfil de navegador.

**Mis alumnos** muestra las membresías principales y vinculadas de la cuenta. Con un solo alumno, la cuenta entra directamente al panel de Apoderado. Con varios, se puede elegir y cambiar de alumno desde el menú. El panel consulta las cuotas y comprobantes canónicos, avisos, informes publicados, notificaciones y pizarrón del curso seleccionado. El vínculo secundario autoriza la consulta de pagos. El estado de lectura pertenece a cada cuenta.

## PostgreSQL desechable

En una base PostgreSQL 17 vacía, ejecutar desde la raíz del repositorio.

```sh
psql "$GUARDIAN_TEST_DB_URL" -v ON_ERROR_STOP=1 -f tests/apoderados-vinculados-isolated.sql
psql "$GUARDIAN_TEST_DB_URL" -v ON_ERROR_STOP=1 -f tests/guardian-flow.sql -f tests/guardian-primary-flow.sql -f tests/guardian-dashboard-flow.sql -f tests/guardian-onboarding-flow.sql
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
  -f supabase/migrations/20261203202616_contexto_dashboard_apoderado.sql \
  -f supabase/migrations/20261211124038_onboarding_invitacion_individual.sql \
  -f tests/guardian-primary-fixture.sql
```

Servir una copia local del sitio con la URL y clave anónima de la API aislada en `assets/supabase-config.js`. La copia puede compartir origen con la API mediante un proxy para `/auth/v1/`, `/rest/v1/` y `/functions/v1/`. Indicar la URL del sitio en `GUARDIAN_TEST_URL`, la URL HTTP de Mailpit en `GUARDIAN_TEST_MAIL_URL` y la contraseña de la fixture en `GUARDIAN_TEST_PASSWORD`. `GUARDIAN_TEST_CHROMIUM` permite usar un ejecutable Chromium instalado.

```sh
node tests/guardian-flow.e2e.cjs
```

La prueba incluye el correo de invitación, el correo de confirmación de una cuenta nueva, aceptación con una cuenta existente, tres colegios en una cuenta, comparación de cobros, informes, avisos, lectura individual de notificaciones, una cuenta sin permiso y revocación. También prueba la aceptación simultánea de una misma invitación principal, el buscador sin tildes y el botón general de invitación. Para repetir la prueba con confirmación automática de Auth, reconstruir la fixture y ejecutar con `GUARDIAN_TEST_AUTOCONFIRM=true`.

## Autenticación de invitaciones

La invitación abre una bienvenida con el alumno, el colegio, el curso y el tipo de vínculo. «Crear cuenta» recoge los datos personales y los consentimientos sin pasar por el asistente de matrícula. «Ya tengo cuenta» abre el acceso oficial en `login.html` con el correo de la invitación precargado. El navegador conserva el enlace pendiente de forma temporal en el mismo origen, y la confirmación o el regreso de Google usan una URL fija sin el token de invitación. El alta crea una cuenta en Supabase Auth. La asociación del alumno se realiza al aceptar la invitación.

La prueba de Google simula el regreso del proveedor y verifica el inicio PKCE y la URL de retorno. La recuperación usa Supabase Auth y un buzón local mediante un adaptador de la función de correo. El correo de invitación se comprueba en HTML y texto plano. Para probar el flujo de invitación móvil con WebKit, usar `GUARDIAN_TEST_WEBKIT=1 GUARDIAN_TEST_INVITATION_ONLY=1` y omitir `GUARDIAN_TEST_CHROMIUM`.

El mensaje de registro es el mismo si Auth acepta la solicitud o señala que el correo ya existe. El flujo conserva las opciones de acceso por contraseña, Google y recuperación.
