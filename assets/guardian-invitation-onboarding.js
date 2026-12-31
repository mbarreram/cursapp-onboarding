window.MX_GUARDIAN_INVITATION_FORM = function (ui) {
  'use strict';
  const { node, button, field } = ui;
  const invitation = window.MX_INVITATION_AUTH;
  const api = window.CURSAPP_SUPABASE;
  let sdk;

  async function auth() {
    if (!sdk) {
      sdk = (async () => {
        if (!window.supabase) {
          await new Promise((resolve, reject) => {
            const script = node('script', null, { src: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2' });
            script.onload = resolve;
            script.onerror = () => reject(new Error('No se pudo conectar con el servicio de acceso.'));
            document.head.append(script);
          });
        }
        return window.supabase.createClient(api.url, api.publishableKey, {
          auth: { flowType: 'pkce', storageKey: api.sdkStorageKey }
        }).auth;
      })().catch(error => { sdk = null; throw error; });
    }
    return sdk;
  }

  function context(data) {
    const card = node('div', null, { class: 'guardian-invitation-details' });
    card.append(node('span', data.kind === 'primary' ? 'Apoderado principal' : 'Segundo apoderado',
      { class: 'guardian-student-role' }), node('h2', window.MX_ROLE_CONTEXT_CARD?.studentName(data) || data.student_name),
      node('p', [window.MX_ROLE_CONTEXT_CARD?.schoolName(data.school_name) || data.school_name,
        window.MX_ROLE_CONTEXT_CARD?.courseName(data) || data.course_name].filter(Boolean).join(' · '), { class: 'muted' }));
    return card;
  }

  function consent(label, link, anchor) {
    const input = node('input', null, { type: 'checkbox', required: '' });
    const wrapper = node('label', null, { class: 'guardian-consent' });
    const text = node('span', label + ' ');
    text.append(node('a', link, { href: '/legal.html#' + anchor, target: '_blank', rel: 'noopener noreferrer' }));
    wrapper.append(input, text);
    return [wrapper, input];
  }

  function passwordField(label, id) {
    const [wrapper, input] = field(label, { id, type: 'password', required: '', autocomplete: 'new-password',
      maxlength: '72', 'aria-describedby': id + '-help' });
    const toggle = node('button', 'Mostrar', { type: 'button', class: 'btn ghost',
      'aria-label': 'Mostrar ' + label.toLowerCase(), 'aria-controls': id, 'aria-pressed': 'false' });
    toggle.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.textContent = show ? 'Ocultar' : 'Mostrar';
      toggle.setAttribute('aria-label', toggle.textContent + ' ' + label.toLowerCase());
      toggle.setAttribute('aria-pressed', String(show));
    });
    const row = node('span', null, { class: 'guardian-password-row' });
    const help = node('small', '', { id: id + '-help', 'aria-live': 'polite' });
    row.append(input, toggle);
    wrapper.append(row, help);
    return { wrapper, input, help };
  }

  function form(data, options) {
    const setup = !options.user;
    const box = node('form', null, { class: 'guardian-form' });
    const draft = options.user?.user_metadata?.guardian_profile || {};
    const [nameLabel, name] = field('Nombre y apellido', { required: '', maxlength: '120', minlength: '3', autocomplete: 'name' });
    const [emailLabel] = field('Correo electrónico', { type: 'email', value: data.email, readonly: '', autocomplete: 'email' });
    const [phoneLabel, phone] = field('Teléfono', { type: 'tel', required: '', maxlength: '30', autocomplete: 'tel' });
    name.value = draft.name || options.user?.user_metadata?.full_name || '';
    phone.value = draft.phone || '';
    const [termsLabel, terms] = consent('Acepto los', 'Términos y condiciones', 'terminos');
    const [privacyLabel, privacy] = consent('Acepto la', 'Política de privacidad', 'privacidad');
    terms.checked = draft.terms === true;
    privacy.checked = draft.privacy === true;
    const submit = node('button', setup ? 'Crear cuenta y continuar' : 'Aceptar vínculo y continuar',
      { type: 'submit', class: 'btn guardian-primary' });
    const result = node('p', '', { role: 'status', 'aria-live': 'polite' });
    box.append(nameLabel, emailLabel, phoneLabel);
    let password, again;
    if (setup) {
      password = passwordField('Contraseña', 'guardian-password');
      again = passwordField('Repetir contraseña', 'guardian-password-confirm');
      box.append(password.wrapper, again.wrapper);
    }
    box.append(termsLabel, privacyLabel, submit, result);

    function checkPasswords() {
      if (!setup) return true;
      const invalid = password.input.value.length < 8 || new TextEncoder().encode(password.input.value).length > 72;
      const mismatch = password.input.value !== again.input.value;
      password.help.textContent = invalid ? 'Usa al menos 8 caracteres y como máximo 72 bytes.' : '';
      again.help.textContent = mismatch ? 'Las contraseñas no coinciden.' : '';
      for (const [control, error] of [[password, invalid], [again, mismatch]]) {
        control.input.setAttribute('aria-invalid', String(error));
      }
      return !invalid && !mismatch;
    }

    if (setup) {
      password.help.textContent = 'Usa al menos 8 caracteres.';
      password.input.addEventListener('input', checkPasswords);
      again.input.addEventListener('input', checkPasswords);
    }
    phone.addEventListener('input', () => phone.setCustomValidity(''));
    box.addEventListener('submit', async event => {
      event.preventDefault();
      if (!checkPasswords()) return;
      const phoneValue = phone.value.trim();
      if (!/^[+0-9 ().-]+$/.test(phoneValue) || !/^\d{8,15}$/.test(phoneValue.replace(/\D/g, ''))) {
        phone.setCustomValidity('Ingresa un teléfono de 8 a 15 dígitos.');
        phone.reportValidity();
        return;
      }
      const profile = { name: name.value.trim(), phone: phoneValue, terms: terms.checked, privacy: privacy.checked };
      submit.disabled = true;
      result.textContent = '';
      if (!setup) {
        try { await options.accept(profile); }
        catch (error) { result.textContent = error.message; }
        finally { submit.disabled = false; }
        return;
      }

      try {
        const { data: signedUp, error } = await (await auth()).signUp({
          email: data.email, password: password.input.value,
          options: { emailRedirectTo: new URL(invitation.login, location.origin).href,
            data: { nombre: profile.name, guardian_profile: profile } }
        });
        if (error && !['user_already_exists', 'email_exists'].includes(error.code)) throw error;
        password.input.value = '';
        again.input.value = '';
        if (signedUp?.session) return await options.resume();
        result.textContent = 'Si corresponde, recibirás un correo para confirmar tu cuenta. Si ya tienes cuenta, elige «Ya tengo cuenta».';
      } catch (error) {
        if (error.code === 'weak_password') {
          password.help.textContent = 'Elige una contraseña más segura.';
          password.input.setAttribute('aria-invalid', 'true');
        } else {
          result.textContent = 'No pudimos continuar. Intenta nuevamente o elige «Ya tengo cuenta» para ingresar o recuperar tu contraseña.';
        }
      } finally {
        submit.disabled = false;
      }
    });
    return box;
  }

  function render(container, data, options) {
    const panel = node('section', null, { class: 'card guardian-welcome' });
    panel.append(context(data));
    const actions = node('div', null, { class: 'guardian-actions' });
    const login = node('a', 'Ya tengo cuenta', { class: 'btn ghost', href: invitation.login });

    if (options.user && (options.user.email || '').toLowerCase() !== data.email) {
      panel.append(node('h3', 'Estás usando otra cuenta'),
        node('p', 'La invitación se envió a ' + data.email + '. Para continuar, cambia a esa cuenta.'),
        button('Cambiar cuenta', options.change));
    } else if (options.user) {
      panel.append(node('p', 'Sesión iniciada como ' + data.email, { class: 'muted' }));
      if (data.needs_profile) panel.append(form(data, options));
      else panel.append(button('Aceptar vínculo', () => options.accept(), 'btn guardian-primary'));
    } else if (options.register) {
      panel.append(node('h3', 'Crea tu cuenta'), form(data, options));
      const google = button('Continuar con Google', async () => {
        const { error } = await (await auth()).signInWithOAuth({
          provider: 'google',
          options: { redirectTo: new URL(invitation.login + '&oauth=google', location.origin).href,
            queryParams: { prompt: 'select_account', login_hint: data.email } }
        });
        if (error) throw new Error('No se pudo iniciar sesión con Google.');
      });
      actions.append(google, login);
    } else {
      panel.append(node('p', 'Accede a MiCursoX para aceptar la invitación.'));
      actions.append(button('Crear cuenta', options.showRegistration, 'btn guardian-primary'), login);
    }
    panel.append(actions);
    container.replaceChildren(panel);
  }
  return { render };
};
