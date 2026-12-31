async function loadFloorPage(floorName) {
  const titleEl = document.getElementById('floorTitle');
  const metaEl = document.getElementById('floorMeta');
  const kpisEl = document.getElementById('floorKpis');
  const rowsEl = document.getElementById('floorRows');
  const waBtn = document.getElementById('waShareBtn');

  const params = new URLSearchParams(window.location.search);
  const accessKey = params.get('k') || '';

  if (!accessKey) {
    titleEl.textContent = 'SL TOWER — Access Key Required';
    metaEl.textContent = 'Open your personal tenant dashboard using the private link sent by the owner.';
    rowsEl.innerHTML = '<tr><td colspan="10">Missing access key (?k=...).</td></tr>';
    return;
  }

  try {
    const res = await apiPost('floorData', { floor: floorName || '', accessKey });
    if (!res.ok) {
      titleEl.textContent = 'Access Denied';
      metaEl.textContent = res.error || 'Invalid access key.';
      rowsEl.innerHTML = '<tr><td colspan="10">Could not verify your private link.</td></tr>';
      return;
    }

    const t = res.tenant;
    titleEl.textContent = `${t.Floor} Floor — ${t.Tenant_Name}`;
    metaEl.textContent = 'SL TOWER · Private Tenant Dashboard (No Password Required)';

    kpisEl.innerHTML = `
      <div class="kpi-box"><div class="label">Entry Date</div><div class="val">${t.Move_In_Date || '—'}</div></div>
      <div class="kpi-box"><div class="label">Opening Balance</div><div class="val">₹${t.Opening_Balance || 0}</div></div>
      <div class="kpi-box"><div class="label">Total Balance Due</div><div class="val">₹${t.Current_Balance_Due || 0}</div></div>
    `;

    if (waBtn) {
      const msg = `SL TOWER ${t.Floor} Floor (${t.Tenant_Name}) — Current Balance Due: ₹${t.Current_Balance_Due || 0}. Link: ${location.href}`;
      const digits = String(t.Phone_WhatsApp || '').replace(/\D/g, '');
      waBtn.href = digits ? `https://wa.me/${digits}?text=${encodeURIComponent(msg)}` : `https://wa.me/?text=${encodeURIComponent(msg)}`;
      waBtn.classList.remove('hidden');
    }

    if (!res.billingRows.length) {
      rowsEl.innerHTML = '<tr><td colspan="10">No bills generated yet for this tenant.</td></tr>';
      return;
    }

    rowsEl.innerHTML = res.billingRows.map(r => {
      const isExempt = String(r.Liability_Status || '').includes('Exempt');
      const isPaid = String(r.Payment_Status || '').trim() === 'Paid';
      const periodLabel = (r.Period_Start || r.Period_End) ? `${r.Period_Start || ''} → ${r.Period_End || ''}` : (r.Reading_Date || '');
      const paidInfo = isPaid ? `Paid${r.Paid_By ? ' (to ' + r.Paid_By + ')' : ''}${r.Paid_Date ? ' · ' + r.Paid_Date : ''}` : (r.Payment_Status || 'Pending');
      return `
        <tr>
          <td>${r.Bill_ID || ''}</td>
          <td>${r.Bill_Type || 'Electricity'}</td>
          <td>${periodLabel}</td>
          <td>${r.Curr_Units || 0}</td>
          <td>₹${r.Electricity_Charge || 0}</td>
          <td>₹${r.Fixed_Share || 0}</td>
          <td>₹${r.Water_Bill || 0}</td>
          <td>₹${r.Old_Balance || 0}</td>
          <td><strong>₹${r.Total_Bill_With_Old || r.Bill_Amount || 0}</strong></td>
          <td><span class="badge ${isPaid ? 'paid' : (isExempt ? 'exempt' : 'pending')}">${paidInfo}</span></td>
        </tr>`;
    }).join('');
  } catch (err) {
    titleEl.textContent = 'Connection error';
    metaEl.textContent = err.message;
  }
}
