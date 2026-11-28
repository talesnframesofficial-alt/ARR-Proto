/* ARR-Proto Supabase integration. Public keys are safe in the browser only with RLS. */
(() => {
  const configKey = 'arrProtoCloudConfig';
  const gate = document.getElementById('cloudGate');
  const message = document.getElementById('gateMessage');
  const errorBox = document.getElementById('cloudError');
  let sb = null;
  let session = null;
  let myProfile = null;
  let shop = null;
  let busy = false;
  let starterSeedPromise = null;
  window.shopStaff = [];
  let recoveringPassword = false;
  let usernameClaimedFor = null;
  let usernameClaimPromise = null;
  function isRecoveryReturn() {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const search = new URLSearchParams(window.location.search);
    return search.get('arr_recovery') === '1' || search.get('type') === 'recovery' || hash.get('type') === 'recovery' || sessionStorage.getItem('arrProtoPasswordRecoveryPending') === '1';
  }

  const authActions = document.querySelector('#authSection .formrow');
  authActions.classList.add('auth-actions');
  const authEmailInput = document.getElementById('authEmail');
  const authIdentityInput = document.getElementById('authIdentity');
  authIdentityInput.autocomplete = 'username';
  authIdentityInput.addEventListener('keydown', event => { if(event.key==='Enter')window.signInCloud(); });
  const authNameInput = document.getElementById('authName');
  authNameInput.value = 'Owner';
  authNameInput.type = 'hidden';
  const authPasswordInput = document.getElementById('authPassword');
  authPasswordInput.autocomplete = 'current-password';
  authPasswordInput.addEventListener('keydown', event => { if(event.key==='Enter')window.signInCloud(); });
  function setAuthMode() {}

  const resetRequestSection = document.createElement('section');
  resetRequestSection.id = 'passwordResetRequestSection';
  resetRequestSection.style.display = 'none';
  resetRequestSection.innerHTML = '<label>Account recovery email<input id="recoveryEmail" type="email" autocomplete="email"></label><div class="formrow"><button class="save" id="sendRecoveryEmail">Send reset link</button><button class="close" id="backToLogin">Back to sign in</button></div>';
  gate.querySelector('.auth-panel').insertBefore(resetRequestSection, errorBox);
  resetRequestSection.querySelector('#sendRecoveryEmail').onclick = () => window.requestPasswordReset();
  resetRequestSection.querySelector('#backToLogin').onclick = () => openGate('authSection', 'Welcome to ARR-Proto', 'Enter your owner password to open the counter. This device stays signed in for your next visit.');
  window.openOwnerPasswordRecovery = function () {
    setError('');
    openGate('passwordResetRequestSection', 'Reset owner password', 'Enter the recovery email for the owner account. We’ll send a secure reset link.');
  };
    setAuthMode('signin');

  const claimSection = document.createElement('section');
  claimSection.id = 'claimUsernameSection';
  claimSection.style.display = 'none';
  claimSection.innerHTML = '<label>Choose a username<input id="claimUsernameInput" autocomplete="username" minlength="3" maxlength="24" placeholder="e.g. owner or counter1"></label><small>Use 3–24 letters or numbers. Dots, underscores, and hyphens are allowed.</small><div class="formrow"><button class="save" id="saveLoginUsername">Save username</button><button class="close" onclick="signOutCloud()">Sign out</button></div>';
  gate.querySelector('.auth-panel').insertBefore(claimSection, errorBox);
  claimSection.querySelector('#saveLoginUsername').onclick = () => window.saveLoginUsername();

  const recoverySection = document.createElement('section');
  recoverySection.id = 'passwordRecoverySection';
  recoverySection.style.display = 'none';
  recoverySection.innerHTML = '<label>New password<input id="recoveryPassword" type="password" autocomplete="new-password" minlength="8"></label><label>Confirm new password<input id="recoveryPasswordConfirm" type="password" autocomplete="new-password" minlength="8"></label><div class="formrow"><button class="save" id="saveRecoveryPassword">Save new password</button></div>';
  gate.querySelector('.auth-panel').insertBefore(recoverySection, errorBox);
  recoverySection.querySelector('#saveRecoveryPassword').onclick = () => window.saveRecoveredPassword();

  // All shop data is read from Supabase. Keep only the in-progress cart in memory.
  persist = function () {};
  cart = {};
  salesLog = [];
  products = [];

  function setMessage(value) { message.textContent = value || ''; }
  function setError(value) { errorBox.textContent = value || ''; }
  function openGate(section, title, description) {
    gate.classList.add('show');
    document.querySelectorAll('#cloudGate section').forEach(node => node.style.display = node.id === section ? '' : 'none');
    document.getElementById('gateTitle').textContent = title;
    setMessage(description);
  }
  function closeGate() { gate.classList.remove('show'); setError(''); }
  function configValues() {
    const injected = window.ARR_CONFIG || {};
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(configKey) || 'null'); } catch {}
    // The project configuration shipped with ARR-Proto is authoritative. Browser-saved
    // values are only a fallback for older deployments without an embedded config.
    return {
      url: injected.url || saved?.url || '',
      key: injected.publishableKey || injected.anonKey || saved?.key || '',
    };
  }
  async function callUsernameFunction(name, payload, accessToken) {
    const cfg = configValues();
    const response = await fetch(`${cfg.url}/functions/v1/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: cfg.key, Authorization: `Bearer ${accessToken || cfg.key}` },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Could not complete username sign-in.');
    return result;
  }
  async function claimUsername(username) {
    const { data, error } = await sb.auth.getSession();
    if (error || !data.session) throw new Error('Sign in again before saving your username.');
    const userId = data.session.user.id;
    if (usernameClaimedFor === userId) return { username: data.session.user.user_metadata?.login_username || username };
    if (usernameClaimPromise) await usernameClaimPromise;
    if (usernameClaimedFor === userId) return { username: data.session.user.user_metadata?.login_username || username };
    usernameClaimPromise = (async () => {
      const result = await callUsernameFunction('claim-username', { username }, data.session.access_token);
      const { data: updated, error: metadataError } = await sb.auth.updateUser({ data: { login_username: result.username } });
      if (metadataError) throw metadataError;
      session = { ...data.session, user: updated.user };
      usernameClaimedFor = userId;
      return result;
    })();
    try { return await usernameClaimPromise; }
    finally { usernameClaimPromise = null; }
  }
  async function connect(url, key) {
    if (!window.supabase?.createClient) throw new Error('Cloud library did not load. Check your internet connection and reload.');
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) throw new Error('Enter the project URL shown in your Supabase project settings.');
    if (!key || /service[_-]?role|secret/i.test(key)) throw new Error('Use the publishable/anon key only. A secret key cannot be used here.');
    localStorage.setItem(configKey, JSON.stringify({ url, key }));
    sb = window.supabase.createClient(url, key);
    const result = await sb.auth.getSession();
    if (result.error) throw result.error;
    session = result.data.session;
    sb.auth.onAuthStateChange((_event, nextSession) => {
      session = nextSession;
      if (_event === 'PASSWORD_RECOVERY' || isRecoveryReturn()) {
        recoveringPassword = true;
        sessionStorage.setItem('arrProtoPasswordRecoveryPending', '1');
        window.setTimeout(() => openGate('passwordRecoverySection', 'Choose a new password', 'Create a new password for your ARR-Proto account.'), 0);
      }
    });
    if (isRecoveryReturn()) {
      recoveringPassword = true;
      sessionStorage.setItem('arrProtoPasswordRecoveryPending', '1');
      openGate('passwordRecoverySection', 'Choose a new password', 'Create a new password for your ARR-Proto account.');
      if (!session) setError('Open the reset link from your email in this browser again to verify it.');
    } else if (session) await routeSession();
    else {
      openGate('authSection', 'Welcome to ARR-Proto', 'Enter your owner password to open the counter. This device stays signed in for your next visit.');
      setAuthMode('signin');
    }
    if (!recoveringPassword) setError('');
  }
  window.connectCloud = async function () {
    setError('');
    try {
      const url = document.getElementById('cloudUrl').value.trim().replace(/\/$/, '');
      const key = document.getElementById('cloudKey').value.trim();
      await connect(url, key);
    } catch (e) { setError(e.message || String(e)); }
  };
  window.disconnectCloud = async function () {
    localStorage.removeItem(configKey);
    if (sb) await sb.auth.signOut();
    sb = null; session = null; myProfile = null; shop = null;
    openGate('connectSection', 'Finish ARR-Proto setup', 'Add the shop connection details to open the counter.');
  };
  window.signInCloud = async function () {
    setError('');
    try {
      if (!sb) throw new Error('Connect the cloud project first.');
      const identity = document.getElementById('authIdentity').value.trim();
      if (!identity) throw new Error('Enter your Owner username or email.');
      const password = document.getElementById('authPassword').value;
      if (!password) throw new Error('Enter your Owner password.');
      if (identity.includes('@')) {
        // Email login uses Supabase Auth directly, avoiding a stale Edge Function
        // deployment when the owner has just reset their password.
        const { data, error } = await sb.auth.signInWithPassword({ email: identity, password });
        if (error) throw error;
        session = data.session;
      } else {
        const result = await callUsernameFunction('username-login', { identity, password });
        if (!result.session?.access_token || !result.session?.refresh_token) throw new Error('The owner sign-in service did not return a session. Refresh and try again.');
        const { data, error } = await sb.auth.setSession({ access_token: result.session.access_token, refresh_token: result.session.refresh_token });
        if (error) throw error;
        if (!data.session?.user) throw new Error('Could not start the private owner session. Refresh the page and try again.');
        session = data.session;
      }
      usernameClaimedFor = session.user.id;
      await routeSession();
    } catch (e) {
      const message=e.message||String(e);
      setError(/invalid.*(login|credential|password)|username.*password/i.test(message) ? 'Owner password not accepted. It must match the account linked to the Owner username; the email signed into this phone does not matter.' : /auth session missing/i.test(message) ? 'The private owner session could not be restored. Refresh the page and enter the owner password again.' : message);
    }
  };
  window.requestPasswordReset = async function () {
    setError('');
    try {
      if (!sb) throw new Error('Connect the cloud project first.');
      const email = document.getElementById('recoveryEmail').value.trim();
      if (!email) throw new Error('Enter your account email first.');
      const redirect = new URL(window.location.origin + window.location.pathname);
      redirect.searchParams.set('arr_recovery', '1');
      const redirectTo = redirect.toString();
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) throw error;
      sessionStorage.setItem('arrProtoPasswordRecoveryPending', '1');
      setError('If an account exists for that email, we’ve sent a password reset link. Check your inbox and spam folder.');
    } catch (e) { setError(e.message || String(e)); }
  };
  window.saveRecoveredPassword = async function () {
    setError('');
    try {
      if (!sb?.auth) throw new Error('Open the password reset link from your email again.');
      const password = document.getElementById('recoveryPassword').value;
      const confirm = document.getElementById('recoveryPasswordConfirm').value;
      if (password.length < 8) throw new Error('Use a password with at least 8 characters.');
      if (password !== confirm) throw new Error('The passwords do not match.');
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw error;
      recoveringPassword = false;
      sessionStorage.removeItem('arrProtoPasswordRecoveryPending');
      history.replaceState(null, '', window.location.pathname);
      session = (await sb.auth.getSession()).data.session;
      await routeSession();
      toast('Password updated successfully');
    } catch (e) { setError(e.message || String(e)); }
  };
  window.saveLoginUsername = async function () {
    setError('');
    try {
      const username = document.getElementById('claimUsernameInput').value.trim();
      await claimUsername(username);
      await routeSession();
    } catch (e) { setError(e.message || String(e)); }
  };
  window.signUpCloud = async function () {
    setError('');
    try {
      if (!sb) throw new Error('Connect the cloud project first.');
      const email = document.getElementById('authEmail').value.trim();
      const password = document.getElementById('authPassword').value;
      const name = document.getElementById('authName').value.trim();
      const username = document.getElementById('authUsername').value.trim();
      if (!email.includes('@') || !name || password.length < 8) throw new Error('Enter your recovery email, your name, and a password with at least 8 characters.');
      if (!/^[a-z0-9][a-z0-9._-]{2,23}$/i.test(username)) throw new Error('Choose a username with 3–24 letters or numbers. Dots, underscores, and hyphens are allowed.');
      const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin + window.location.pathname, data: { display_name: name, login_username: username } } });
      if (error) throw error;
      if (data.session) { session = data.session; await claimUsername(username); await routeSession(); }
      else setError('Check your email for the confirmation link, then return here and sign in.');
    } catch (e) { setError(e.message || String(e)); }
  };
  window.signOutCloud = async function () {
    if (sb) await sb.auth.signOut();
    session = null; myProfile = null; shop = null; products = []; salesLog = []; cart = {}; usernameClaimedFor = null;
    renderProducts(); renderCart();
    openGate('authSection', 'Welcome to ARR-Proto', 'Enter your owner password to open the counter. This device stays signed in for your next visit.');
      setAuthMode('signin');
  };
  window.createCloudShop = async function () {
    setError('');
    try {
      const { data, error } = await sb.rpc('arr_create_shop', { p_name: document.getElementById('shopName').value.trim(), p_display_name: document.getElementById('authName').value.trim() });
      if (error) throw error;
      await routeSession();
      if (data?.invite_code) toast('Staff join code: ' + data.invite_code);
    } catch (e) { setError(e.message || String(e)); }
  };
  window.joinCloudShop = async function () {
    setError('');
    try {
      const { error } = await sb.rpc('arr_join_shop', { p_invite_code: document.getElementById('inviteCode').value.trim(), p_display_name: document.getElementById('authName').value.trim() });
      if (error) throw error;
      await routeSession();
    } catch (e) { setError(e.message || String(e)); }
  };
  function showCloudError(error) {
    console.error(error);
    setError(error?.message || String(error));
    gate.classList.add('show');
  }
  async function routeSession() {
    setError('');
    if (!session?.user) {
      products = []; salesLog = []; cart = {};
      renderProducts(); renderCart();
      openGate('authSection', 'Welcome to ARR-Proto', 'Enter your owner password to open the counter. This device stays signed in for your next visit.');
      setAuthMode('signin');
      return;
    }
    const { data: profile, error: profileError } = await sb.from('arr_profiles').select('user_id,shop_id,role,display_name').eq('user_id', session.user.id).maybeSingle();
    if (profileError) throw profileError;
    if (!profile) {
      openGate('shopSection', 'Set up your counter', 'Add your shop name to finish setting up the owner counter.');
      return;
    }
    if (profile.role !== 'owner') {
      await sb.auth.signOut();
      session=null; myProfile=null;
      openGate('authSection', 'Owner access only', 'This account is not the owner account for ARR-Proto.');
      return;
    }
    myProfile = profile;
    activeRole = profile.role === 'owner' ? 'Owner' : 'Staff';
    const settingsResult = await sb.rpc('arr_get_shop_settings');
    if (settingsResult.error) throw settingsResult.error;
    shop = settingsResult.data;
    taxRate = Number(shop.tax_rate || 0);
    document.getElementById('roleLabel').textContent = `${shop.name} · ${activeRole}`;
    const rolePick = document.getElementById('rolePick');
    if(rolePick){rolePick.value = activeRole; rolePick.disabled = true; rolePick.title = 'Owner access';}
    setRole(activeRole);
    await refreshCloudData();
    closeGate();
    window.clearInterval(window.arrCloudRefresh);
    window.arrCloudRefresh = window.setInterval(() => refreshCloudData().catch(showCloudError), 45000);
  }
  async function fetchAllSales() {
    let rows = [], start = 0, pageSize = 500;
    while (true) {
      const { data, error } = await sb.from('arr_sales')
        .select('id,receipt_no,created_by,customer,payment_method,subtotal,discount,tax_rate,tax,total,gross_profit,created_at,arr_sale_items(id,product_id,item_name,quantity,unit_price,unit_cost,line_total,line_profit)')
        .order('created_at', { ascending: false }).range(start, start + pageSize - 1);
      if (error) throw error;
      rows = rows.concat(data || []);
      if (!data || data.length < pageSize) break;
      start += pageSize;
    }
    return rows;
  }
  async function seedStarterCatalogueIfEmpty(existingProducts, existingCategories) {
    if (existingProducts.length || myProfile?.role !== 'owner') return false;
    const seedKey = `arrProtoStarterCatalog:${shop.shop_id}`;
    if (localStorage.getItem(seedKey) === 'done') return false;
    if (!starterSeedPromise) starterSeedPromise = (async () => {
      const response = await fetch(new URL('starter-products.csv', window.location.href));
      if (!response.ok) throw new Error('The starter product list could not be loaded. Check that starter-products.csv is published beside index.html.');
      const starterRows = parseProductsCSV(await response.text());
      const known = new Set(existingCategories.map(name => String(name).toLowerCase()));
      for (const name of [...new Set(starterRows.map(row => row.category))]) {
        if (known.has(name.toLowerCase())) continue;
        const { error } = await sb.rpc('arr_create_category', { p_name:name });
        if (error) throw error;
        known.add(name.toLowerCase());
      }
      const { error } = await sb.from('arr_products').insert(starterRows.map(row => ({ shop_id:shop.shop_id, name:row.name, category:row.category, price:row.price, cost:row.cost, emoji:row.emoji, active:true })));
      if (error) throw error;
      localStorage.setItem(seedKey, 'done');
    })();
    try { await starterSeedPromise; }
    catch (error) { localStorage.removeItem(seedKey); throw new Error(`Starter products could not be added: ${error.message || error}`); }
    finally { starterSeedPromise = null; }
    return true;
  }
  async function refreshCloudData() {
    if (!sb || !myProfile) return;
    const categoryResult = await sb.rpc('arr_list_categories');
    if (categoryResult.error) throw categoryResult.error;
    cats = ['All items', ...(categoryResult.data || [])];
    if (!cats.includes(category)) category = 'All items';
    const productResult = await sb.rpc('arr_list_products');
    if (productResult.error) throw productResult.error;
    const productsData = productResult.data || [];
    if (await seedStarterCatalogueIfEmpty(productsData, categoryResult.data || [])) return refreshCloudData();
    let s = [], members = { data:[] };
    if (myProfile.role === 'owner') {
      [s,members] = await Promise.all([fetchAllSales(), sb.from('arr_profiles').select('user_id,display_name,role')]);
      if (members.error) throw members.error;
    }
    const memberNames = Object.fromEntries((members.data || []).map(x => [x.user_id, x.display_name || x.role]));
    window.shopStaff = members.data || [];
    products = productsData.map(x => ({ id:x.id, name:x.name, cat:x.category, price:Number(x.price), cost:Number(x.cost), emoji:x.emoji, active:x.active, color:'#edf4ef' }));
    salesLog = s.map(x => ({ id:x.receipt_no, saleId:x.id, date:x.created_at, staff:memberNames[x.created_by] || 'Staff', customer:x.customer, method:x.payment_method, subtotal:Number(x.subtotal), discount:Number(x.discount), tax:Number(x.tax), total:Number(x.total), profit:Number(x.gross_profit), items:(x.arr_sale_items || []).map(i => ({ id:i.product_id, name:i.item_name, quantity:i.quantity, price:Number(i.unit_price), cost:Number(i.unit_cost), lineProfit:Number(i.line_profit) })) }));
    renderCats(); renderProducts(); renderCart(); updateTodayStats();
    if (typeof renderProductManager === 'function' && document.getElementById('manage')?.classList.contains('show')) renderProductManager();
  }
  window.syncCloudData = async function () { try { await refreshCloudData(); toast('Cloud data is up to date'); } catch (e) { showCloudError(e); } };
  window.arrCloud = {
    refresh: refreshCloudData,
    createCategory: name => sb.rpc('arr_create_category', { p_name:name }),
    renameCategory: (oldName, newName) => sb.rpc('arr_rename_category', { p_old_name:oldName, p_new_name:newName }),
    archiveCategory: name => sb.rpc('arr_archive_category', { p_name:name }),
    importProducts: rows => sb.from('arr_products').insert(rows.map(row => ({ ...row, shop_id:shop.shop_id })))
  };
  window.signInCloud = window.signInCloud;

  // Product writes are owner-only in both the interface and database policies.
  saveItem = async function () {
    const name = document.getElementById('newName').value.trim();
    const productCategory = document.getElementById('newCat').value;
    const price = Number(document.getElementById('newPrice').value || 0);
    const cost = Number(document.getElementById('newCost').value || 0);
    if (!name || !Number.isFinite(price) || price < 0 || !Number.isFinite(cost) || cost < 0) return toast('Enter a name and valid selling price and item cost');
    if (!productCategory) return toast('Choose the correct category before saving this product');
    const current = editingItemId ? products.find(p => String(p.id) === String(editingItemId)) : null;
    const row = { shop_id:shop.shop_id, name, category:productCategory, price, cost, emoji:document.getElementById('newEmoji').value || '📦', active:current ? current.active !== false : true };
    const result = editingItemId ? await sb.from('arr_products').update(row).eq('id', editingItemId) : await sb.from('arr_products').insert(row);
    if (result.error) return toast(result.error.message);
    editingItemId = null;
    ['newName','newPrice','newCost','newEmoji'].forEach(id => document.getElementById(id).value='');
    closeProductEditor();
    await refreshCloudData(); renderProductManager(); toast('Product saved');
  };
  toggleArchive = async function (id) {
    const p = products.find(x => x.id === id); if (!p) return;
    const { error } = await sb.from('arr_products').update({ active:!p.active, updated_at:new Date().toISOString() }).eq('id',id);
    if (error) return toast(error.message);
    await refreshCloudData(); renderProductManager(); toast(p.active ? 'Item archived' : 'Item restored');
  };
  function renderCloudReceipt(sale) {
    const shopName=document.getElementById('receiptShopName'), shopAddress=document.getElementById('receiptShopAddress');
    if(shopName)shopName.textContent=shop?.name||'ARR-Proto';
    if(shopAddress)shopAddress.textContent=shop?.address||'';
    const body = document.getElementById('receiptBody');
    body.innerHTML = `<div style="text-align:center">Bill #${esc(sale.id)}<br>${new Date(sale.date).toLocaleString()}<br>${sale.customer ? `Customer: ${esc(sale.customer)}<br>` : ''}Served by ${esc(sale.staff)}</div><hr>${sale.items.map(item => `<div class="receipt-line"><span>${esc(item.name)} × ${item.quantity}<br><small>${money(item.price)} each</small></span><b>${money(item.price * item.quantity)}</b></div>`).join('')}<div class="receipt-line"><span>Payment</span><b>${esc(sale.method)}</b></div><div class="receipt-line receipt-total"><span>Total</span><span>${money(sale.total)}</span></div><p style="text-align:center;margin-top:18px">Thank you. Visit again!</p>`;
  }
  completeSale = async function () {
    if (busy || !Object.keys(cart).length) return;
    busy = true;
    const chargeButton = document.getElementById('checkout'); chargeButton.disabled = true;
    try {
      const shownTotal = Number(document.getElementById('total').textContent.replace(/[₹,]/g,''));
      await refreshCloudData();
      const refreshedTotal = subtotalVal() - discountAmt(subtotalVal()) + (subtotalVal()-discountAmt(subtotalVal()))*taxRate/100;
      renderCart();
      if (Math.abs(refreshedTotal-shownTotal) > 0.01) return toast('Cloud prices or tax changed. Review the updated bill and charge again.');
      if (method === 'Cash' && Number(document.getElementById('cashReceived').value || 0) < refreshedTotal) return toast('Cash received is less than the amount due');
      const items = Object.entries(cart).map(([id,quantity]) => ({ product_id:id, quantity, expected_price:Number(products.find(p=>p.id===id).price) }));
      const { data, error } = await sb.rpc('arr_record_sale', { p_customer:document.getElementById('customer').value.trim(), p_payment_method:method, p_discount:discountAmt(subtotalVal()), p_tax_rate:taxRate, p_items:items });
      if (error) throw error;
      const saleItems = Object.entries(cart).map(([id,quantity]) => { const p=products.find(x=>x.id===id); return { id, name:p.name, quantity, price:Number(p.price), cost:Number(p.cost||0), lineProfit:(Number(p.price)-Number(p.cost||0))*quantity }; });
      const subtotal = subtotalVal(), ratio = subtotal ? Math.max(0,(subtotal-discountAmt(subtotal))/subtotal) : 1;
      saleItems.forEach(i=>i.lineProfit*=ratio);
      const sale = { id:data.receipt_no, saleId:data.id, date:data.created_at, customer:document.getElementById('customer').value.trim(), method, subtotal:Number(data.subtotal), discount:Number(data.discount), tax:Number(data.tax), total:Number(data.total), profit:Number(data.profit), items:saleItems, staff:myProfile.display_name || activeRole };
      cart={}; discountValue=0; document.getElementById('customer').value='';
      await refreshCloudData(); renderCart(); closeCheckout(); renderCloudReceipt(sale); document.getElementById('receipt').classList.add('show'); toast('Bill saved to cloud');
    } catch (e) { toast(e.message || String(e)); }
    finally { busy=false; chargeButton.disabled=!Object.keys(cart).length; }
  };
  const oldCheckout = openCheckout;
  openCheckout = async function () { try { await refreshCloudData(); renderCart(); if (subtotalVal()) oldCheckout(); } catch(e) { toast(e.message || String(e)); } };
  function renderStaffManagement() {
    const node=document.getElementById('staffManagementRows');
    if(!node)return;
    const staff=(window.shopStaff||[]).filter(member=>member.role==='staff');
    node.innerHTML=staff.length?staff.map(member=>`<div class="staff-row"><span><b>${esc(member.display_name||'Unnamed staff')}</b><small style="display:block;color:var(--muted)">Counter staff</small></span><button class="close" onclick="editStaffName('${member.user_id}')">Rename</button><button class="close remove-staff" onclick="removeStaffMember('${member.user_id}')">Remove</button></div>`).join(''):'<small>No staff accounts have joined yet.</small>';
  }
  configureSettings = function () {
    if(activeRole!=='Owner')return toast('Owner access required');
    document.getElementById('settingsShopName').value=shop.name||'';
    document.getElementById('settingsOwnerName').value=myProfile.display_name||'';
    document.getElementById('settingsAddress').value=shop.address||'';
    document.getElementById('settingsTax').value=String(taxRate);
    const inviteField=document.getElementById('settingsInviteCode');if(inviteField)inviteField.value=shop.invite_code||'';
    renderStaffManagement();
    document.getElementById('settingsModal').classList.add('show');
  };
  window.closeSettings=function(){document.getElementById('settingsModal').classList.remove('show');};
  window.saveShopSettings=async function(){
    if(activeRole!=='Owner')return toast('Owner access required');
    const name=document.getElementById('settingsShopName').value.trim(),address=document.getElementById('settingsAddress').value.trim();
    const displayName=document.getElementById('settingsOwnerName').value.trim(),tax=Number(document.getElementById('settingsTax').value);
    if(!name||!Number.isFinite(tax)||tax<0||tax>100)return toast('Enter a shop name and a tax rate from 0 to 100');
    const {error}=await sb.rpc('arr_update_shop_settings',{p_name:name,p_address:address,p_tax_rate:tax,p_display_name:displayName});
    if(error)return toast(error.message||String(error));
    await routeSession();configureSettings();toast('Shop settings saved');
  };
  window.editStaffName=async function(userId){
    if(activeRole!=='Owner')return toast('Owner access required');
    const member=(window.shopStaff||[]).find(item=>String(item.user_id)===String(userId));if(!member)return;
    const name=prompt('Staff name:',member.display_name||'');if(name===null)return;
    const {error}=await sb.rpc('arr_update_staff_name',{p_user_id:userId,p_display_name:name.trim()});
    if(error)return toast(error.message||String(error));
    await refreshCloudData();renderStaffManagement();toast('Staff name updated');
  };
  window.removeStaffMember=async function(userId){
    if(activeRole!=='Owner')return toast('Owner access required');
    const member=(window.shopStaff||[]).find(item=>String(item.user_id)===String(userId));if(!member)return;
    if(!confirm(`Remove ${member.display_name||'this staff member'} from this shop?`))return;
    const {error}=await sb.rpc('arr_remove_staff',{p_user_id:userId});
    if(error)return toast(error.message||String(error));
    await routeSession();configureSettings();toast('Staff access removed');
  };
  const baseApplyDiscount = applyDiscount;
  applyDiscount = function () { if(activeRole!=='Owner') return toast('Only the owner can apply a discount'); baseApplyDiscount(); };
  window.migrateLocalCatalogue = async function () {
    if(activeRole!=='Owner')return toast('Owner access required');
    try { const legacy=JSON.parse(localStorage.getItem('counterProducts')||'[]'); if(!Array.isArray(legacy)||!legacy.length)return toast('No previous catalogue found in this browser'); for(const p of legacy){const {error}=await sb.from('arr_products').insert({shop_id:shop.shop_id,name:p.name,category:p.category||p.cat||'Other',price:Number(p.price),cost:Number(p.cost||0),emoji:p.emoji||'📦',active:p.active!==false});if(error)throw error;} await refreshCloudData();toast('This browser’s catalogue is now in the cloud');} catch(e){toast(e.message||String(e));}
  };
  window.copyStaffCode = async function () {
    if (activeRole !== 'Owner') return toast('Owner access required');
    const code=shop?.invite_code; if(!code)return toast('Invite code unavailable');
    try { await navigator.clipboard.writeText(code); toast('Staff invite code copied: '+code); }
    catch (_) { prompt('Share this one-time shop code with staff:',code); }
  };
  const baseOpenReports = openReports;
  openReports = function () {
    if (activeRole !== 'Owner') return toast('Reports are available to the owner');
    baseOpenReports();
    const from = document.getElementById('reportFrom').value;
    const to = document.getElementById('reportTo').value;
    const rows = salesLog.filter(x => !x.voided).filter(x => {
      const day = reportDateValue(new Date(x.date));
      return (!from || day >= from) && (!to || day <= to);
    });
    const totals = new Map();
    rows.forEach(sale => {
      const items = Array.isArray(sale.items) ? sale.items : [];
      const itemSubtotal = items.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0), 0);
      const subtotal = Number(sale.subtotal || itemSubtotal);
      const discount = Math.max(0, Number(sale.discount || 0));
      const netRatio = subtotal > 0 ? Math.max(0, (subtotal - discount) / subtotal) : 1;
      items.forEach(item => {
        const name = String(item.name || 'Unnamed item');
        const key = String(item.id || name) + '\u0000' + name;
        const current = totals.get(key) || { name, quantity: 0, sales: 0, profit: 0 };
        const quantity = Number(item.quantity || 0);
        current.quantity += quantity;
        current.sales += Number(item.price || 0) * quantity * netRatio;
        current.profit += Number(item.lineProfit || 0);
        totals.set(key, current);
      });
    });
    const body = document.getElementById('productReportRows');
    const reportCount = document.getElementById('itemReportCount');
    if (reportCount) reportCount.textContent = `${totals.size} ${totals.size === 1 ? 'item' : 'items'}`;
    body.innerHTML = totals.size ? [...totals.values()].sort((a,b) => b.sales-a.sales).map(item =>
      `<tr><td>${esc(item.name)}</td><td>${item.quantity}</td><td>${money(item.sales)}</td><td>${money(item.profit)}</td></tr>`
    ).join('') : '<tr><td colspan="4" class="report-empty">No item sales in this date range.</td></tr>';
  };
  window.downloadBackup = async function () {
    if(activeRole!=='Owner')return toast('Owner access required');
    const payload={app:'ARR-Proto',version:2,exportedAt:new Date().toISOString(),shop:shop.name,categories:cats.filter(x=>x!=='All items'),products,sales:salesLog};
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));a.download='ARR-Proto-cloud-export-'+new Date().toISOString().slice(0,10)+'.json';a.click();URL.revokeObjectURL(a.href);
  };
  window.restoreBackup = function (input) {
    if(activeRole!=='Owner')return toast('Owner access required');
    const file=input.files?.[0];if(!file)return;
    const reader=new FileReader();reader.onload=async()=>{try{const d=JSON.parse(reader.result);if(d.app!=='ARR-Proto'||!Array.isArray(d.products))throw new Error('Choose an ARR-Proto catalogue or backup JSON file.');if(!confirm('Import these catalogue items into the cloud shop? Existing sales will not be replaced.'))return;const rows=d.products.map(p=>({shop_id:shop.shop_id,name:p.name,category:p.category||p.cat||'Other',price:Number(p.price),cost:Number(p.cost||0),emoji:p.emoji||'📦',active:p.active!==false}));for(const row of rows){const {error}=await sb.from('arr_products').insert(row);if(error)throw error;}await refreshCloudData();toast('Catalogue imported to cloud');}catch(e){toast(e.message||String(e));}finally{input.value='';}};reader.readAsText(file);
  };
  window.addEventListener('online',()=>{if(myProfile)refreshCloudData().catch(showCloudError)});
  const values=configValues();document.getElementById('cloudUrl').value=values.url||'';document.getElementById('cloudKey').value=values.key||'';
  if(values.url&&values.key){connect(values.url,values.key).catch(e=>{openGate('connectSection','ARR-Proto needs a connection','Check the app setup and try again.');setError(e.message||String(e));});}
  else openGate('connectSection','ARR-Proto setup needed','This copy of the app needs its shop connection configured before it can open.');
})();
