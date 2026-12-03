// OTOMATİK ÜRETİLDİ — elle düzenleme! Kaynak: albrus-firma/main.js
// Yeniden üret:  node albrus-sunucu/core-uret.js
module.exports = function createCore(ctx) {
  const { run, getAll, getOne, insertAndGet, saveDb } = ctx;
  const GIRIS_TIPLERI = new Set(['giris', 'tahsilat', 'bankadan-cekilen', 'gelen-havale']);
  const BANKA_TRANSFER_TUR = new Set(['bankaya-yatirilan', 'bankadan-cekilen']);
  function isGiris(tur) { return GIRIS_TIPLERI.has(tur); }

function yesilOncekiToplam(proje_id, hakedis_no, poz_id) {
  const row = getOne(`
    SELECT COALESCE(SUM(s.bu_miktar),0) as v
    FROM hakedis_satirlar s
    JOIN hakedisler h ON h.id = s.hakedis_id
    WHERE h.proje_id = ? AND h.hakedis_no < ? AND s.poz_id = ?`,
    [proje_id, hakedis_no, poz_id]);
  return row ? row.v : 0;
}

function hesaplaIcmal(hakedis_id, mod) {
  const h = getOne('SELECT * FROM hakedisler WHERE id = ?', [hakedis_id]);
  if (!h) return null;
  mod = mod || 'iscilik';
  const pozlar = getAll('SELECT * FROM hakedis_pozlar WHERE proje_id = ? ORDER BY sira, id', [h.proje_id]);
  const buMap = {};
  getAll('SELECT * FROM hakedis_satirlar WHERE hakedis_id = ?', [hakedis_id]).forEach(s => { buMap[s.poz_id] = s.bu_miktar || 0; });
  const rows = pozlar.map(p => {
    const isc = Number(p.bf_iscilik) || 0, mlz = Number(p.bf_malzeme) || 0;
    const bf = mod === 'malzeme' ? mlz : mod === 'tum' ? (isc + mlz) : isc;    // H/O birim fiyat (B) — seçilen moda göre
    const kesifMiktar = Number(p.kesif_miktar) || 0;                          // G keşif miktarı (A)
    const kesifTutar  = kesifMiktar * bf;                                     // I keşif tutarı (C=A×B)
    const onceki = yesilOncekiToplam(h.proje_id, h.hakedis_no, p.id);         // M önceki miktar (E)
    const bu     = buMap[p.id] || 0;                                          // N bu defa miktar (F)
    const toplam = onceki + bu;                                               // L toplam miktar (D)
    const oran   = kesifMiktar ? (toplam / kesifMiktar) : 0;                  // J gerçekleşme % (D/A)
    const toplamTutar = toplam * bf;                                          // P toplam tutar (G=B×D)
    const oncekiTutar = onceki * bf;                                          // Q önceki tutar (H=E×B)
    const buTutar     = toplamTutar - oncekiTutar;                            // R bu defa tutar (I=G−H)
    return { poz: p, bf, bfIscilik: Number(p.bf_iscilik) || 0, bfMalzeme: Number(p.bf_malzeme) || 0,
             kesifMiktar, kesifTutar, onceki, bu, toplam, oran, toplamTutar, oncekiTutar, buTutar };
  });
  const sum = k => rows.reduce((a, r) => a + (r[k] || 0), 0);
  const toplamlar = {
    kesifTutar: sum('kesifTutar'), toplamTutar: sum('toplamTutar'),
    oncekiTutar: sum('oncekiTutar'), buTutar: sum('buTutar')
  };
  return { hakedis: h, rows, toplamlar, mod };
}

function tutarToplam(tablo, proje_id, hakedis_no, sadeceOnceki) {
  const op = sadeceOnceki ? '<' : '<=';
  const sat = getAll(
    `SELECT t.miktar, t.birim_fiyat, t.parite FROM ${tablo} t
     JOIN hakedisler h ON h.id = t.hakedis_id
     WHERE h.proje_id = ? AND h.hakedis_no ${op} ?`,
    [proje_id, hakedis_no]);
  return sat.reduce((a, s) => {
    const par = Number(s.parite) || 0;
    return a + (Number(s.miktar) || 0) * (Number(s.birim_fiyat) || 0) * (par > 0 ? par : 1);
  }, 0);
}

function cekHareketGeriAl(cs) {
  const belge = `CEK-${cs.id}`;
  if (cs.hesap_tip === 'banka') {
    const h = getOne('SELECT * FROM banka_hareketleri WHERE belge_no = ? ORDER BY id DESC LIMIT 1', [belge]);
    if (h) {
      const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [h.hesap_id]);
      if (hesap) run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [hesap.bakiye + (h.tur === 'giris' ? -h.tutar : h.tutar), hesap.id]);
      run('DELETE FROM banka_hareketleri WHERE id = ?', [h.id]);
    }
  } else {
    const h = getOne('SELECT * FROM kasa_hareketleri WHERE belge_no = ? ORDER BY id DESC LIMIT 1', [belge]);
    if (h) {
      const kasa = getOne('SELECT * FROM kasalar WHERE id = ?', [h.kasa_id]);
      if (kasa) run('UPDATE kasalar SET bakiye = ? WHERE id = ?', [kasa.bakiye + (isGiris(h.tur) ? -h.tutar : h.tutar), kasa.id]);
      run('DELETE FROM kasa_hareketleri WHERE id = ?', [h.id]);
    }
  }
}

function yazAcilisHareketi(hesap_id, tutar, tarih, aciklama) {
  run('INSERT INTO banka_hareketleri (hesap_id, tarih, tur, tutar, aciklama, belge_no, kaynak) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [hesap_id, tarih || new Date().toISOString().split('T')[0],
     tutar >= 0 ? 'giris' : 'cikis', Math.abs(tutar),
     aciklama || 'Açılış bakiyesi (önceki yıldan devir)', '', 'acilis']);
}

function hesapBakiyeHesapla(hesap_id, tarihOncesi) {
  const kosul = tarihOncesi ? ' AND tarih < ?' : '';
  const par   = tarihOncesi ? [hesap_id, tarihOncesi] : [hesap_id];
  return getAll(`SELECT tur, tutar FROM banka_hareketleri WHERE hesap_id = ?${kosul}`, par)
    .reduce((t, h) => t + (isGiris(h.tur) ? h.tutar : -h.tutar), 0);
}
  const H = {};
  H["kasalar:getir"] = () =>
  getAll('SELECT * FROM kasalar ORDER BY para_birimi, ad');
  H["kasalar:ekle"] = (_, d) => {
  const r = insertAndGet('kasalar',
    'INSERT INTO kasalar (ad, para_birimi, bakiye) VALUES (?, ?, ?)',
    [d.ad, d.para_birimi, d.bakiye ?? 0]
  );
  saveDb();
  return r;
};
  H["kasalar:guncelle"] = (_, d) => {
  run('UPDATE kasalar SET ad = ?, para_birimi = ? WHERE id = ?',
    [d.ad, d.para_birimi, d.id]);
  saveDb();
  return getOne('SELECT * FROM kasalar WHERE id = ?', [d.id]);
};
  H["kasalar:sil"] = (_, id) => {
  const hareketSayisi = getOne('SELECT COUNT(*) as n FROM kasa_hareketleri WHERE kasa_id = ?', [id]).n;
  if (hareketSayisi > 0) throw new Error('Bu kasada hareket var, silinemez.');
  run('DELETE FROM kasalar WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["sonraki:fis:no"] = () => {
  // Fiş no, hem kasa hem banka tablosundaki 'F-XXXX' numaralarinin en buyugunden
  // uretilir (ortak, surekli sira). Boylece banka fisleri de artar.
  const row = getOne(`
    SELECT MAX(n) as max FROM (
      SELECT CAST(REPLACE(belge_no, 'F-', '') AS INTEGER) AS n
        FROM kasa_hareketleri  WHERE belge_no LIKE 'F-%'
      UNION ALL
      SELECT CAST(REPLACE(belge_no, 'F-', '') AS INTEGER) AS n
        FROM banka_hareketleri WHERE belge_no LIKE 'F-%'
    )
  `);
  const next = (row?.max ?? 0) + 1;
  return 'F-' + String(next).padStart(4, '0');
};
  H["kasa:hareketler"] = (_, kasa_id) =>
  getAll(`
    SELECT kh.*, c.ad as cari_ad, p.ad as proje_ad, o.ad as ortak_ad, o.soyad as ortak_soyad
    FROM kasa_hareketleri kh
    LEFT JOIN cariler c ON c.id = kh.cari_id
    LEFT JOIN projeler p ON p.id = kh.proje_id
    LEFT JOIN ortaklar o ON o.id = kh.ortak_id
    WHERE kh.kasa_id = ?
    ORDER BY kh.tarih DESC, kh.id DESC
  `, [kasa_id]);
  H["kasa:rapor"] = (_, { bas, bit, kasa_id }) => {
  const where = [];
  const params = [];
  if (bas)     { where.push('kh.tarih >= ?'); params.push(bas); }
  if (bit)     { where.push('kh.tarih <= ?'); params.push(bit); }
  if (kasa_id) { where.push('kh.kasa_id = ?'); params.push(kasa_id); }
  const whereStr = where.length ? 'WHERE ' + where.join(' AND ') : '';
  return getAll(`
    SELECT kh.*, k.ad as kasa_ad, k.para_birimi,
           c.ad as cari_ad, p.ad as proje_ad
    FROM kasa_hareketleri kh
    JOIN kasalar k ON k.id = kh.kasa_id
    LEFT JOIN cariler c ON c.id = kh.cari_id
    LEFT JOIN projeler p ON p.id = kh.proje_id
    ${whereStr}
    ORDER BY kh.kasa_id ASC, kh.tarih ASC, kh.id ASC
  `, params);
};
  H["kasa:fis:ekle"] = (_, d) => {
  console.log('[kasa:fis:ekle]', JSON.stringify(d));
  const kasa = getOne('SELECT * FROM kasalar WHERE id = ?', [d.kasa_id]);
  if (!kasa) throw new Error('Kasa bulunamadı');
  if (!d.tutar || d.tutar <= 0) throw new Error('Tutar sıfırdan büyük olmalıdır');

  const fis = insertAndGet('kasa_hareketleri',
    'INSERT INTO kasa_hareketleri (kasa_id, tarih, tur, tutar, aciklama, belge_no, cari_id, proje_id, ortak_id, kategori_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [Number(d.kasa_id), d.tarih, d.tur, Number(d.tutar), d.aciklama ?? '', d.belge_no ?? '',
     d.cari_id ? Number(d.cari_id) : null, d.proje_id ? Number(d.proje_id) : null,
     d.ortak_id ? Number(d.ortak_id) : null, d.kategori_id ? Number(d.kategori_id) : null]
  );

  const yeniBakiye = kasa.bakiye + (isGiris(d.tur) ? fis.tutar : -fis.tutar);
  run('UPDATE kasalar SET bakiye = ? WHERE id = ?', [yeniBakiye, kasa.id]);
  console.log('[kasa:fis:ekle] yeni bakiye:', yeniBakiye);

  // Banka transfer: bankaya-yatirilan veya bankadan-cekilen ise karşı banka hesabını güncelle
  if (BANKA_TRANSFER_TUR.has(d.tur) && d.banka_id) {
    const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [Number(d.banka_id)]);
    if (hesap) {
      const bankaTur   = d.tur === 'bankaya-yatirilan' ? 'giris' : 'cikis';
      const bankaDelta = d.tur === 'bankaya-yatirilan' ? fis.tutar : -fis.tutar;
      const aciklama   = d.tur === 'bankaya-yatirilan'
        ? `Kasadan transfer (${kasa.ad}) #${fis.id}`
        : `Kasaya transfer (${kasa.ad}) #${fis.id}`;
      run('INSERT INTO banka_hareketleri (hesap_id, tarih, tur, tutar, aciklama, belge_no) VALUES (?, ?, ?, ?, ?, ?)',
        [hesap.id, fis.tarih, bankaTur, fis.tutar, aciklama, fis.belge_no ?? '']);
      run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [hesap.bakiye + bankaDelta, hesap.id]);
    }
  }

  if (fis.cari_id) {
    const cariTur = isGiris(d.tur) ? 'alacak' : 'borc';
    run('INSERT INTO cari_hareketleri (cari_id, tarih, tur, tutar, para_birimi, aciklama, belge_no, kaynak) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [fis.cari_id, fis.tarih, cariTur, fis.tutar, kasa.para_birimi, fis.aciklama, fis.belge_no, 'kasa']);
    const alan = kasa.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
    const cari = getOne('SELECT * FROM cariler WHERE id = ?', [fis.cari_id]);
    if (cari) {
      const delta = cariTur === 'alacak' ? -fis.tutar : fis.tutar;
      run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + delta, fis.cari_id]);
    }
  }

  saveDb();
  return fis;
};
  H["kasa:fis:sil"] = (_, id) => {
  const fis = getOne('SELECT * FROM kasa_hareketleri WHERE id = ?', [id]);
  if (!fis) return false;
  const kasa = getOne('SELECT * FROM kasalar WHERE id = ?', [fis.kasa_id]);
  const delta = isGiris(fis.tur) ? -fis.tutar : fis.tutar;
  if (kasa) run('UPDATE kasalar SET bakiye = ? WHERE id = ?', [kasa.bakiye + delta, kasa.id]);

  // Banka transfer tersine çevir
  if (BANKA_TRANSFER_TUR.has(fis.tur)) {
    const bankaHareket = getOne(
      `SELECT * FROM banka_hareketleri WHERE aciklama LIKE ? ORDER BY id DESC LIMIT 1`,
      [`%#${fis.id}`]
    );
    if (bankaHareket) {
      const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [bankaHareket.hesap_id]);
      if (hesap) {
        const bankaDelta = bankaHareket.tur === 'giris' ? -bankaHareket.tutar : bankaHareket.tutar;
        run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [hesap.bakiye + bankaDelta, hesap.id]);
      }
      run('DELETE FROM banka_hareketleri WHERE id = ?', [bankaHareket.id]);
    }
  }

  if (fis.cari_id && kasa) {
    const alan = kasa.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
    const cari = getOne('SELECT * FROM cariler WHERE id = ?', [fis.cari_id]);
    if (cari) {
      const cariDelta = isGiris(fis.tur) ? fis.tutar : -fis.tutar;
      run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + cariDelta, fis.cari_id]);
    }
    run("DELETE FROM cari_hareketleri WHERE cari_id=? AND tutar=? AND tarih=? AND kaynak='kasa'",
      [fis.cari_id, fis.tutar, fis.tarih]);
  }

  // Personel ödemesi / avans / maaş ise personel hareketini de geri al
  const ph = getOne(
    "SELECT * FROM personel_hareketleri WHERE tur='borc' AND tutar=? AND tarih=? AND aciklama=? AND kaynak IN ('kasa_odeme','avans','maas_odeme') ORDER BY id DESC LIMIT 1",
    [fis.tutar, fis.tarih, fis.aciklama || '']);
  if (ph) {
    run('DELETE FROM personel_hareketleri WHERE id=?', [ph.id]);
    // Maaş ödemesi ise (belge MAA-XXXX) maas_odemeleri kaydını da sil
    if (fis.belge_no && /^MAA-/.test(fis.belge_no)) {
      const moId = parseInt(String(fis.belge_no).replace('MAA-', ''), 10);
      if (moId) run('DELETE FROM maas_odemeleri WHERE id=?', [moId]);
    }
  }

  run('DELETE FROM kasa_hareketleri WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["hesap:transfer"] = (_, d) => {
  const tutar = Number(d.tutar);
  if (!tutar || tutar <= 0) throw new Error('Tutar sıfırdan büyük olmalıdır.');
  if (d.kaynak_tip === d.hedef_tip && Number(d.kaynak_id) === Number(d.hedef_id))
    throw new Error('Kaynak ve hedef aynı olamaz.');
  const tarih = d.tarih || new Date().toISOString().split('T')[0];

  const oku = (tip, id) => tip === 'banka'
    ? getOne('SELECT id, banka_adi as ad, para_birimi, bakiye FROM banka_hesaplari WHERE id = ?', [id])
    : getOne('SELECT id, ad, para_birimi, bakiye FROM kasalar WHERE id = ?', [id]);
  const kaynak = oku(d.kaynak_tip, Number(d.kaynak_id));
  const hedef  = oku(d.hedef_tip, Number(d.hedef_id));
  if (!kaynak || !hedef) throw new Error('Kaynak/hedef hesap bulunamadı.');
  if (kaynak.para_birimi !== hedef.para_birimi)
    throw new Error('Farklı para birimleri arasında transfer yapılamaz.');

  const cikisAck = `Transfer → ${hedef.ad}`;
  const girisAck = `Transfer ← ${kaynak.ad}`;

  if (d.kaynak_tip === 'banka') {
    run('INSERT INTO banka_hareketleri (hesap_id, tarih, tur, tutar, aciklama) VALUES (?,?,?,?,?)', [kaynak.id, tarih, 'cikis', tutar, cikisAck]);
    run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [kaynak.bakiye - tutar, kaynak.id]);
  } else {
    run('INSERT INTO kasa_hareketleri (kasa_id, tarih, tur, tutar, aciklama) VALUES (?,?,?,?,?)', [kaynak.id, tarih, 'odeme', tutar, cikisAck]);
    run('UPDATE kasalar SET bakiye = ? WHERE id = ?', [kaynak.bakiye - tutar, kaynak.id]);
  }
  if (d.hedef_tip === 'banka') {
    run('INSERT INTO banka_hareketleri (hesap_id, tarih, tur, tutar, aciklama) VALUES (?,?,?,?,?)', [hedef.id, tarih, 'giris', tutar, girisAck]);
    run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [hedef.bakiye + tutar, hedef.id]);
  } else {
    run('INSERT INTO kasa_hareketleri (kasa_id, tarih, tur, tutar, aciklama) VALUES (?,?,?,?,?)', [hedef.id, tarih, 'tahsilat', tutar, girisAck]);
    run('UPDATE kasalar SET bakiye = ? WHERE id = ?', [hedef.bakiye + tutar, hedef.id]);
  }
  saveDb();
  return true;
};
  H["banka:hesaplar"] = () =>
  getAll(`
    SELECT b.*,
           (SELECT CASE WHEN a.tur = 'cikis' THEN -a.tutar ELSE a.tutar END
              FROM banka_hareketleri a
             WHERE a.hesap_id = b.id AND a.kaynak = 'acilis' LIMIT 1) AS acilis,
           (SELECT a.tarih FROM banka_hareketleri a
             WHERE a.hesap_id = b.id AND a.kaynak = 'acilis' LIMIT 1) AS acilis_tarih
    FROM banka_hesaplari b
    ORDER BY b.para_birimi, b.banka_adi
  `);
  H["banka:hesap:ekle"] = (_, d) => {
  const acilis = Number(d.bakiye) || 0;
  const r = insertAndGet('banka_hesaplari',
    'INSERT INTO banka_hesaplari (banka_adi, hesap_no, para_birimi, bakiye) VALUES (?, ?, ?, ?)',
    [d.banka_adi, d.hesap_no ?? '', d.para_birimi, acilis]
  );
  if (acilis !== 0) yazAcilisHareketi(r.id, acilis, d.acilis_tarih, d.acilis_aciklama);
  saveDb();
  return getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [r.id]);
};
  H["banka:acilis:ayarla"] = (_, d) => {
  const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [Number(d.hesap_id)]);
  if (!hesap) throw new Error('Banka hesabı bulunamadı');

  run("DELETE FROM banka_hareketleri WHERE hesap_id = ? AND kaynak = 'acilis'", [hesap.id]);
  const tutar = Number(d.tutar) || 0;
  if (tutar !== 0) yazAcilisHareketi(hesap.id, tutar, d.tarih, d.aciklama);

  run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [hesapBakiyeHesapla(hesap.id), hesap.id]);
  saveDb();
  return getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [hesap.id]);
};
  H["banka:devir"] = (_, d) => {
  const tarih = d?.tarih;
  if (!tarih) return d?.hesap_id ? 0 : [];
  if (d.hesap_id) return hesapBakiyeHesapla(Number(d.hesap_id), tarih);
  return getAll('SELECT id, banka_adi, para_birimi FROM banka_hesaplari ORDER BY para_birimi, banka_adi')
    .map(h => ({ ...h, devir: hesapBakiyeHesapla(h.id, tarih) }));
};
  H["banka:hesap:guncelle"] = (_, d) => {
  run('UPDATE banka_hesaplari SET banka_adi = ?, hesap_no = ?, para_birimi = ? WHERE id = ?',
    [d.banka_adi, d.hesap_no ?? '', d.para_birimi, d.id]);
  saveDb();
  return getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [d.id]);
};
  H["banka:hesap:sil"] = (_, id) => {
  // Açılış/devir hareketi silmeye engel değildir; hesapla birlikte kaldırılır.
  const hareketSayisi = getOne(
    "SELECT COUNT(*) as n FROM banka_hareketleri WHERE hesap_id = ? AND COALESCE(kaynak,'') <> 'acilis'",
    [id]).n;
  if (hareketSayisi > 0) throw new Error('Bu hesapta hareket var, silinemez.');
  run("DELETE FROM banka_hareketleri WHERE hesap_id = ? AND COALESCE(kaynak,'') = 'acilis'", [id]);
  run('DELETE FROM banka_hesaplari WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["banka:hareketler"] = (_, hesap_id) =>
  getAll(`
    SELECT bh.*, c.ad as cari_ad, p.ad as proje_ad, o.ad as ortak_ad, o.soyad as ortak_soyad
    FROM banka_hareketleri bh
    LEFT JOIN cariler c ON c.id = bh.cari_id
    LEFT JOIN projeler p ON p.id = bh.proje_id
    LEFT JOIN ortaklar o ON o.id = bh.ortak_id
    WHERE bh.hesap_id = ?
    ORDER BY bh.tarih DESC, bh.id DESC
  `, [hesap_id]);
  H["banka:rapor"] = (_, { bas, bit, hesap_id }) => {
  const where = [];
  const params = [];
  if (bas)      { where.push('bh.tarih >= ?'); params.push(bas); }
  if (bit)      { where.push('bh.tarih <= ?'); params.push(bit); }
  if (hesap_id) { where.push('bh.hesap_id = ?'); params.push(hesap_id); }
  const whereStr = where.length ? 'WHERE ' + where.join(' AND ') : '';
  return getAll(`
    SELECT bh.*, b.banka_adi, b.para_birimi,
           c.ad as cari_ad, p.ad as proje_ad
    FROM banka_hareketleri bh
    JOIN banka_hesaplari b ON b.id = bh.hesap_id
    LEFT JOIN cariler c ON c.id = bh.cari_id
    LEFT JOIN projeler p ON p.id = bh.proje_id
    ${whereStr}
    ORDER BY bh.hesap_id ASC, bh.tarih ASC, bh.id ASC
  `, params);
};
  H["banka:fis:ekle"] = (_, d) => {
  const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [d.hesap_id]);
  if (!hesap) throw new Error('Banka hesabı bulunamadı');
  if (!d.tutar || d.tutar <= 0) throw new Error('Tutar sıfırdan büyük olmalıdır');
  const fis = insertAndGet('banka_hareketleri',
    'INSERT INTO banka_hareketleri (hesap_id, tarih, tur, tutar, aciklama, belge_no, cari_id, proje_id, ortak_id, kategori_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [Number(d.hesap_id), d.tarih, d.tur, Number(d.tutar), d.aciklama ?? '', d.belge_no ?? '',
     d.cari_id ? Number(d.cari_id) : null, d.proje_id ? Number(d.proje_id) : null,
     d.ortak_id ? Number(d.ortak_id) : null, d.kategori_id ? Number(d.kategori_id) : null]
  );
  const yeniBakiye = hesap.bakiye + (isGiris(d.tur) ? fis.tutar : -fis.tutar);
  run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [yeniBakiye, hesap.id]);

  if (fis.cari_id) {
    const cariTur = isGiris(d.tur) ? 'alacak' : 'borc';
    run('INSERT INTO cari_hareketleri (cari_id, tarih, tur, tutar, para_birimi, aciklama, belge_no, kaynak) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [fis.cari_id, fis.tarih, cariTur, fis.tutar, hesap.para_birimi, fis.aciklama, fis.belge_no, 'banka']);
    const alan = hesap.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
    const cari = getOne('SELECT * FROM cariler WHERE id = ?', [fis.cari_id]);
    if (cari) {
      const delta = cariTur === 'alacak' ? -fis.tutar : fis.tutar;
      run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + delta, fis.cari_id]);
    }
  }

  saveDb();
  return fis;
};
  H["banka:fis:sil"] = (_, id) => {
  const fis = getOne('SELECT * FROM banka_hareketleri WHERE id = ?', [id]);
  if (!fis) return false;
  const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [fis.hesap_id]);
  const delta = isGiris(fis.tur) ? -fis.tutar : fis.tutar;
  if (hesap) run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [hesap.bakiye + delta, hesap.id]);

  if (fis.cari_id && hesap) {
    const alan = hesap.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
    const cari = getOne('SELECT * FROM cariler WHERE id = ?', [fis.cari_id]);
    if (cari) {
      const cariDelta = isGiris(fis.tur) ? fis.tutar : -fis.tutar;
      run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + cariDelta, fis.cari_id]);
    }
    run("DELETE FROM cari_hareketleri WHERE cari_id=? AND tutar=? AND tarih=? AND kaynak='banka'",
      [fis.cari_id, fis.tutar, fis.tarih]);
  }

  // Personel ödemesi / avans / maaş ise personel hareketini de geri al
  const ph = getOne(
    "SELECT * FROM personel_hareketleri WHERE tur='borc' AND tutar=? AND tarih=? AND aciklama=? AND kaynak IN ('kasa_odeme','avans','maas_odeme') ORDER BY id DESC LIMIT 1",
    [fis.tutar, fis.tarih, fis.aciklama || '']);
  if (ph) {
    run('DELETE FROM personel_hareketleri WHERE id=?', [ph.id]);
    if (fis.belge_no && /^MAA-/.test(fis.belge_no)) {
      const moId = parseInt(String(fis.belge_no).replace('MAA-', ''), 10);
      if (moId) run('DELETE FROM maas_odemeleri WHERE id=?', [moId]);
    }
  }

  run('DELETE FROM banka_hareketleri WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["banka:fis:guncelle"] = (_, d) => {
  const id = Number(d.id);
  const eski = getOne('SELECT * FROM banka_hareketleri WHERE id = ?', [id]);
  if (!eski) throw new Error('Hareket bulunamadı.');
  if (eski.kaynak === 'acilis') throw new Error('Açılış/devir hareketi buradan düzenlenemez — Hesabı Düzenle ekranını kullanın.');
  if (eski.belge_no && /^MAA-/.test(eski.belge_no)) throw new Error('Maaş ödemesine bağlı hareket buradan düzenlenemez.');
  if (!d.tutar || d.tutar <= 0) throw new Error('Tutar sıfırdan büyük olmalıdır');

  // 1) Eski etkiyi geri al (banka bakiyesi + cari)
  const eskiHesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [eski.hesap_id]);
  if (eskiHesap) {
    const geri = isGiris(eski.tur) ? -eski.tutar : eski.tutar;
    run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [eskiHesap.bakiye + geri, eskiHesap.id]);
    if (eski.cari_id) {
      const alan = eskiHesap.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
      const cari = getOne('SELECT * FROM cariler WHERE id = ?', [eski.cari_id]);
      // cari geri alma, banka bakiyesinin tersidir (alacak -tutar işlemişti → +tutar geri)
      if (cari) run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] - geri, eski.cari_id]);
      run("DELETE FROM cari_hareketleri WHERE cari_id=? AND tutar=? AND tarih=? AND kaynak='banka'",
        [eski.cari_id, eski.tutar, eski.tarih]);
    }
  }

  // 2) Satırı güncelle
  const hesap_id = Number(d.hesap_id ?? eski.hesap_id);
  const tarih    = d.tarih ?? eski.tarih;
  const tur      = d.tur ?? eski.tur;
  const tutar    = Number(d.tutar);
  const aciklama = d.aciklama ?? '';
  const belge_no = d.belge_no ?? '';
  const cari_id  = d.cari_id ? Number(d.cari_id) : null;
  const proje_id = d.proje_id ? Number(d.proje_id) : null;
  const ortak_id = d.ortak_id ? Number(d.ortak_id) : null;
  const kategori_id = d.kategori_id ? Number(d.kategori_id) : null;
  run('UPDATE banka_hareketleri SET hesap_id=?, tarih=?, tur=?, tutar=?, aciklama=?, belge_no=?, cari_id=?, proje_id=?, ortak_id=?, kategori_id=? WHERE id=?',
    [hesap_id, tarih, tur, tutar, aciklama, belge_no, cari_id, proje_id, ortak_id, kategori_id, id]);

  // 3) Yeni etkiyi uygula
  const yh = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [hesap_id]);
  if (!yh) throw new Error('Banka hesabı bulunamadı');
  run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [yh.bakiye + (isGiris(tur) ? tutar : -tutar), yh.id]);
  if (cari_id) {
    const cariTur = isGiris(tur) ? 'alacak' : 'borc';
    run('INSERT INTO cari_hareketleri (cari_id, tarih, tur, tutar, para_birimi, aciklama, belge_no, kaynak) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [cari_id, tarih, cariTur, tutar, yh.para_birimi, aciklama, belge_no, 'banka']);
    const alan = yh.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
    const cari = getOne('SELECT * FROM cariler WHERE id = ?', [cari_id]);
    if (cari) {
      const delta = cariTur === 'alacak' ? -tutar : tutar;
      run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + delta, cari_id]);
    }
  }

  saveDb();
  return getOne('SELECT * FROM banka_hareketleri WHERE id = ?', [id]);
};
  H["stok-gruplan:getir"] = () => {
  return getAll('SELECT * FROM stok_gruplan ORDER BY ad');
};
  H["stok-gruplan:ekle"] = (_, d) => {
  const r = insertAndGet('stok_gruplan',
    'INSERT INTO stok_gruplan (ad, kod, aciklama, parent_id) VALUES (?, ?, ?, ?)',
    [d.ad || '', d.kod || '', d.aciklama || '', d.parent_id || null]
  );
  saveDb();
  return r;
};
  H["stok-gruplan:guncelle"] = (_, d) => {
  run('UPDATE stok_gruplan SET ad = ?, kod = ?, aciklama = ?, parent_id = ? WHERE id = ?',
    [d.ad || '', d.kod || '', d.aciklama || '', d.parent_id || null, d.id]);
  saveDb();
  return true;
};
  H["stok-gruplan:sil"] = (_, id) => {
  // Alt grupları ve stokları silinen grubun üst grubuna taşı
  const g = getOne('SELECT parent_id FROM stok_gruplan WHERE id = ?', [id]);
  const ust = g ? g.parent_id : null;
  run('DELETE FROM stok_gruplan WHERE id = ?', [id]);
  run('UPDATE stok_gruplan SET parent_id = ? WHERE parent_id = ?', [ust, id]);
  run('UPDATE stoklar SET grup_id = ? WHERE grup_id = ?', [ust, id]);
  saveDb();
  return true;
};
  H["stoklar:byGrup"] = (_, grup_id) => {
  return getAll('SELECT * FROM stoklar WHERE grup_id = ? OR (? IS NULL AND grup_id IS NULL) ORDER BY ad',
    [grup_id, grup_id]);
};
  H["cariler:getir"] = (_, f) => {
  if (f?.tur) return getAll('SELECT * FROM cariler WHERE tur = ? ORDER BY ad', [f.tur]);
  return getAll('SELECT * FROM cariler ORDER BY ad');
};
  H["cariler:ekle"] = (_, d) => {
  const r = insertAndGet('cariler',
    'INSERT INTO cariler (ad, tur, telefon, adres, vergi_no, fatura_no_prefix) VALUES (?, ?, ?, ?, ?, ?)',
    [d.ad, d.tur, d.telefon ?? '', d.adres ?? '', d.vergi_no ?? '', d.fatura_no_prefix ?? '']
  );
  // Açılış bakiyesi — borç: cari bize borçlu (+), alacak: biz cariye borçluyuz (−)
  const acilis = Math.abs(Number(d.acilis) || 0);
  if (acilis > 0) {
    const pb = d.acilis_pb === 'IQD' ? 'IQD' : 'USD';
    const yon = d.acilis_yon === 'alacak' ? 'alacak' : 'borc';
    const alan = pb === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
    const delta = yon === 'borc' ? acilis : -acilis;
    run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [delta, r.id]);
    run('INSERT INTO cari_hareketleri (cari_id, tarih, tur, tutar, para_birimi, aciklama, belge_no, kaynak) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [r.id, d.acilis_tarih || new Date().toISOString().split('T')[0], yon, acilis, pb, 'Açılış bakiyesi', '', 'acilis']);
  }
  saveDb();
  return getOne('SELECT * FROM cariler WHERE id = ?', [r.id]);
};
  H["cariler:guncelle"] = (_, d) => {
  run('UPDATE cariler SET ad = ?, tur = ?, telefon = ?, adres = ?, vergi_no = ?, fatura_no_prefix = ? WHERE id = ?',
    [d.ad, d.tur, d.telefon ?? '', d.adres ?? '', d.vergi_no ?? '', d.fatura_no_prefix ?? '', d.id]);
  saveDb();
  return getOne('SELECT * FROM cariler WHERE id = ?', [d.id]);
};
  H["cariler:sil"] = (_, id) => {
  const hareket = getOne('SELECT COUNT(*) as n FROM cari_hareketleri WHERE cari_id = ?', [id]).n;
  if (hareket > 0) throw new Error('Bu carinin hareketi var, silinemez.');
  const fatura = getOne('SELECT COUNT(*) as n FROM faturalar WHERE cari_id = ?', [id]).n;
  if (fatura > 0) throw new Error('Bu cariye ait fatura/irsaliye var, silinemez.');
  run('DELETE FROM cariler WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["cari:ekstre"] = (_, cari_id) =>
  getAll('SELECT * FROM cari_hareketleri WHERE cari_id = ? ORDER BY tarih DESC, id DESC', [cari_id]);
  H["projeler:getir"] = () =>
  getAll('SELECT * FROM projeler ORDER BY id DESC');
  H["projeler:ekle"] = (_, d) => {
  const r = insertAndGet('projeler',
    'INSERT INTO projeler (ad, aciklama, durum, baslangic, bitis) VALUES (?, ?, ?, ?, ?)',
    [d.ad, d.aciklama ?? '', d.durum ?? 'aktif', d.baslangic ?? '', d.bitis ?? '']
  );
  saveDb();
  return r;
};
  H["projeler:guncelle"] = (_, id, d) => {
  run('UPDATE projeler SET ad=?, aciklama=?, durum=?, baslangic=?, bitis=? WHERE id=?',
    [d.ad, d.aciklama ?? '', d.durum ?? 'aktif', d.baslangic ?? '', d.bitis ?? '', id]);
  saveDb();
  return getOne('SELECT * FROM projeler WHERE id = ?', [id]);
};
  H["projeler:sil"] = (_, id) => {
  const k = getOne('SELECT COUNT(*) as n FROM kasa_hareketleri WHERE proje_id = ?', [id]).n;
  const b = getOne('SELECT COUNT(*) as n FROM banka_hareketleri WHERE proje_id = ?', [id]).n;
  if (k + b > 0) throw new Error('Bu projeye bağlı kasa/banka hareketi var, silinemez.');
  run('DELETE FROM projeler WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["proje:ozet"] = () => {
  const projeler = getAll('SELECT * FROM projeler ORDER BY id DESC');
  return projeler.map(p => {
    const rows = getAll(`
      SELECT tur, para_birimi, SUM(tutar) as toplam FROM (
        SELECT kh.tur as tur, k.para_birimi as para_birimi, kh.tutar as tutar
        FROM kasa_hareketleri kh JOIN kasalar k ON k.id = kh.kasa_id WHERE kh.proje_id = ?
        UNION ALL
        SELECT bh.tur as tur, b.para_birimi as para_birimi, bh.tutar as tutar
        FROM banka_hareketleri bh JOIN banka_hesaplari b ON b.id = bh.hesap_id WHERE bh.proje_id = ?
      ) GROUP BY tur, para_birimi
    `, [p.id, p.id]);
    const gelir = {}, gider = {};
    rows.forEach(r => {
      if (isGiris(r.tur)) gelir[r.para_birimi] = (gelir[r.para_birimi] || 0) + r.toplam;
      else                gider[r.para_birimi] = (gider[r.para_birimi] || 0) + r.toplam;
    });
    const kar = {};
    new Set([...Object.keys(gelir), ...Object.keys(gider)]).forEach(pb => {
      kar[pb] = (gelir[pb] || 0) - (gider[pb] || 0);
    });
    // Sözleşme/keşif bedeli (malzeme keşfi + işçilik keşfi), para birimine göre
    const kesif = {};
    getAll('SELECT para_birimi, SUM(miktar*birim_fiyat) as t FROM proje_kesif WHERE proje_id=? GROUP BY para_birimi', [p.id])
      .forEach(r => { if (r.para_birimi) kesif[r.para_birimi] = (kesif[r.para_birimi] || 0) + (r.t || 0); });
    getAll('SELECT para_birimi, SUM(gun*gundelik) as t FROM proje_iscilik_kesif WHERE proje_id=? GROUP BY para_birimi', [p.id])
      .forEach(r => { if (r.para_birimi) kesif[r.para_birimi] = (kesif[r.para_birimi] || 0) + (r.t || 0); });
    return { ...p, gelir, gider, kar, kesif };
  });
};
  H["proje:hareketler"] = (_, proje_id) =>
  getAll(`
    SELECT * FROM (
      SELECT kh.tarih as tarih, kh.tur as tur, kh.tutar as tutar, kh.aciklama as aciklama,
             k.para_birimi as para_birimi, k.ad as hesap, 'Kasa' as kaynak
      FROM kasa_hareketleri kh JOIN kasalar k ON k.id = kh.kasa_id WHERE kh.proje_id = ?
      UNION ALL
      SELECT bh.tarih as tarih, bh.tur as tur, bh.tutar as tutar, bh.aciklama as aciklama,
             b.para_birimi as para_birimi, b.banka_adi as hesap, 'Banka' as kaynak
      FROM banka_hareketleri bh JOIN banka_hesaplari b ON b.id = bh.hesap_id WHERE bh.proje_id = ?
    ) ORDER BY tarih DESC
  `, [proje_id, proje_id]);
  H["kesif:getir"] = (_, proje_id, tur) => {
  const rows = getAll(
    'SELECT * FROM proje_kesif WHERE proje_id=? AND tur=? ORDER BY sira,id',
    [proje_id, tur]
  ).map(s => ({ ...s, tutar: (Number(s.miktar)||0) * (Number(s.birim_fiyat)||0) }));
  const genelToplam = rows.reduce((a,r) => a + r.tutar, 0);
  return { rows, genelToplam };
};
  H["kesif:kaydet"] = (_, proje_id, tur, satirlar) => {
  run('DELETE FROM proje_kesif WHERE proje_id=? AND tur=?', [proje_id, tur]);
  (satirlar||[]).forEach((s,i) =>
    run('INSERT INTO proje_kesif (proje_id,tur,poz_no,ad,birim,miktar,birim_fiyat,para_birimi,sira) VALUES (?,?,?,?,?,?,?,?,?)',
      [proje_id, tur, s.poz_no||'', s.ad||'', s.birim||'Adet',
       Number(s.miktar)||0, Number(s.birim_fiyat)||0, s.para_birimi||'USD', i+1])
  );
  saveDb();
  return true;
};
  H["iscilik:getir"] = (_, proje_id) => {
  const rows = getAll(
    'SELECT * FROM proje_iscilik_kesif WHERE proje_id=? ORDER BY sira,id',
    [proje_id]
  ).map(s => ({ ...s, toplam: (Number(s.gun)||0) * (Number(s.gundelik)||0) }));
  const genelToplam = rows.reduce((a,r) => a + r.toplam, 0);
  return { rows, genelToplam };
};
  H["iscilik:kaydet"] = (_, proje_id, satirlar) => {
  run('DELETE FROM proje_iscilik_kesif WHERE proje_id=?', [proje_id]);
  (satirlar||[]).forEach((s,i) =>
    run('INSERT INTO proje_iscilik_kesif (proje_id,isci_adi,gun,gundelik,para_birimi,sira) VALUES (?,?,?,?,?,?)',
      [proje_id, s.isci_adi||'', Number(s.gun)||0, Number(s.gundelik)||0, s.para_birimi||'USD', i+1])
  );
  saveDb();
  return true;
};
  H["3d:getir"] = (_, kesif_id) => {
  return getOne('SELECT * FROM proje_kesif_3d WHERE kesif_id=?', [kesif_id]) || null;
};
  H["3d:kaydet"] = (_, kesif_id, x, y, z, rx, ry, rz, olcek) => {
  const existing = getOne('SELECT id FROM proje_kesif_3d WHERE kesif_id=?', [kesif_id]);
  if (existing) {
    run('UPDATE proje_kesif_3d SET x=?, y=?, z=?, rotasyon_x=?, rotasyon_y=?, rotasyon_z=?, olcek=? WHERE kesif_id=?',
      [x, y, z, rx, ry, rz, olcek, kesif_id]);
  } else {
    run('INSERT INTO proje_kesif_3d (kesif_id, x, y, z, rotasyon_x, rotasyon_y, rotasyon_z, olcek) VALUES (?,?,?,?,?,?,?,?)',
      [kesif_id, x, y, z, rx, ry, rz, olcek]);
  }
  saveDb();
  return true;
};
  H["kat-plani:kaydet"] = (_, proje_id, data) => {
  const existing = getOne('SELECT id FROM proje_kat_plani WHERE proje_id=?', [proje_id]);
  const itemsJson = JSON.stringify(data.items || []);

  if (existing) {
    run('UPDATE proje_kat_plani SET resim_data=?, items_json=?, tur=?, guncelleme_tarihi=CURRENT_TIMESTAMP WHERE proje_id=?',
      [data.resim || null, itemsJson, data.tur || 'elektrik', proje_id]);
  } else {
    run('INSERT INTO proje_kat_plani (proje_id, resim_data, items_json, tur) VALUES (?,?,?,?)',
      [proje_id, data.resim || null, itemsJson, data.tur || 'elektrik']);
  }
  saveDb();
  return true;
};
  H["kat-plani:getir"] = (_, proje_id) => {
  const row = getOne('SELECT * FROM proje_kat_plani WHERE proje_id=?', [proje_id]);
  if (!row) return { resim: null, items: [] };
  return {
    resim: row.resim_data,
    items: row.items_json ? JSON.parse(row.items_json) : []
  };
};
  H["depo:kaydet"] = (_, proje_id, data) => {
  const existing = getOne('SELECT id FROM proje_depo_3d WHERE proje_id=?', [proje_id]);
  const nesnelerJson = JSON.stringify(data.nesneler || []);
  const katmanlarJson = JSON.stringify(data.katmanlar || []);

  if (existing) {
    run('UPDATE proje_depo_3d SET nesneler_json=?, katmanlar_json=?, tur=?, guncelleme_tarihi=CURRENT_TIMESTAMP WHERE proje_id=?',
      [nesnelerJson, katmanlarJson, data.tur || 'elektrik', proje_id]);
  } else {
    run('INSERT INTO proje_depo_3d (proje_id, nesneler_json, katmanlar_json, tur) VALUES (?,?,?,?)',
      [proje_id, nesnelerJson, katmanlarJson, data.tur || 'elektrik']);
  }
  saveDb();
  return true;
};
  H["depo:getir"] = (_, proje_id) => {
  const row = getOne('SELECT * FROM proje_depo_3d WHERE proje_id=?', [proje_id]);
  if (!row) return { nesneler: [], katmanlar: [] };
  return {
    nesneler: row.nesneler_json ? JSON.parse(row.nesneler_json) : [],
    katmanlar: row.katmanlar_json ? JSON.parse(row.katmanlar_json) : []
  };
};
  H["editor3d:kaydet"] = (_, proje_id, data) => {
  const existing = getOne('SELECT id FROM proje_3d_editor WHERE proje_id=?', [proje_id]);
  const nesnelerJson = JSON.stringify(data.nesneler || []);

  if (existing) {
    run('UPDATE proje_3d_editor SET nesneler_json=?, tur=?, guncelleme_tarihi=CURRENT_TIMESTAMP WHERE proje_id=?',
      [nesnelerJson, data.tur || 'elektrik', proje_id]);
  } else {
    run('INSERT INTO proje_3d_editor (proje_id, nesneler_json, tur) VALUES (?,?,?)',
      [proje_id, nesnelerJson, data.tur || 'elektrik']);
  }
  saveDb();
  return true;
};
  H["editor3d:getir"] = (_, proje_id) => {
  const row = getOne('SELECT * FROM proje_3d_editor WHERE proje_id=?', [proje_id]);
  if (!row) return { nesneler: [] };
  return {
    nesneler: row.nesneler_json ? JSON.parse(row.nesneler_json) : []
  };
};
  H["dwg:openDxf"] = async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'DXF Dosyası Seç (AutoCAD\'da export edin)',
    properties: ['openFile'],
    filters: [{ name: 'AutoCAD DXF', extensions: ['dxf'] }]
  });
  if (canceled || !filePaths?.length) return { ok: false };
  return { ok: true, filePath: filePaths[0] };
};
  H["dwg:parseDxf"] = async (_, filePath) => {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.split('\n');

    // Step 1: Parse BLOCKS section to get block descriptions
    const blockDescs = {}; // C1 -> "CEILING RECESSED..."
    let inBlocks = false;
    let currentBlockName = '';
    let i = 0;

    while (i < lines.length && i < lines.length / 2) { // BLOCKS section is early, limit scan
      const lineNum = lines[i].trim();
      if (lineNum === '0') {
        const entityType = lines[i + 1]?.trim();

        if (entityType === 'SECTION') {
          const nextCode = lines[i + 2]?.trim();
          if (nextCode === '2' && lines[i + 3]?.trim() === 'BLOCKS') {
            inBlocks = true;
            i += 4;
            continue;
          }
        }

        if (inBlocks && entityType === 'ENDSEC') {
          break; // end of BLOCKS
        }

        if (inBlocks && entityType === 'BLOCK') {
          let j = i + 2;
          while (j < lines.length && lines[j].trim() !== '0') {
            const code = lines[j].trim();
            if (code === '2') {
              currentBlockName = lines[j + 1]?.trim() || '';
              blockDescs[currentBlockName] = currentBlockName; // default to block name
            }
            j += 2;
          }
        }

        // First TEXT in a block = description
        if (inBlocks && entityType === 'TEXT' && currentBlockName) {
          let j = i + 2;
          while (j < lines.length && lines[j].trim() !== '0') {
            const code = lines[j].trim();
            if (code === '1') {
              const desc = lines[j + 1]?.trim() || '';
              if (desc && blockDescs[currentBlockName] === currentBlockName) {
                blockDescs[currentBlockName] = desc; // overwrite default
              }
              break; // only first TEXT
            }
            j += 2;
          }
        }
      }
      i++;
    }

    // Step 2: Parse ENTITIES section to count INSERT instances
    const blocks = {}; // block name -> { layer, count, description }
    i = 0;
    while (i < lines.length) {
      const lineNum = lines[i].trim();
      if (lineNum === '0') {
        const entityType = lines[i + 1]?.trim();

        // INSERT entity: count instances
        if (entityType === 'INSERT') {
          let layer = 'elektrik', blockName = '';
          let j = i + 2;
          while (j < lines.length && lines[j].trim() !== '0') {
            const code = lines[j].trim();
            if (code === '8') layer = (lines[j + 1]?.trim() || '').toLowerCase();
            if (code === '2') blockName = (lines[j + 1]?.trim() || '');
            j += 2;
          }
          if (blockName) {
            const mappedLayer = mapDxfLayer(layer);
            if (!blocks[blockName]) {
              blocks[blockName] = { layer: mappedLayer, count: 0, description: blockDescs[blockName] || blockName };
            }
            blocks[blockName].count++;
          }
          i = j;
          continue;
        }

        // TEXT entity: fallback (for non-block text entities)
        if (entityType === 'TEXT') {
          let layer = 'elektrik', text = '';
          let j = i + 2;
          while (j < lines.length && lines[j].trim() !== '0') {
            const code = lines[j].trim();
            if (code === '8') layer = (lines[j + 1]?.trim() || '').toLowerCase();
            if (code === '1') text = lines[j + 1]?.trim() || '';
            j += 2;
          }
          if (text && !blocks[text]) {
            blocks[text] = { layer: mapDxfLayer(layer), count: 1, description: text };
          }
          i = j;
          continue;
        }
      }
      i++;
    }

    // Convert to entity array: { layer, text, count }
    const entities = Object.entries(blocks).map(([name, info]) => ({
      layer: info.layer,
      text: info.description, // use description (malzeme adı)
      count: info.count
    }));

    return entities;
  } catch (e) {
    return { error: e.message };
  }
};
  H["sonraki:fatura:no"] = (_, tur, cari_id) => {
  // Cari özel prefix'i varsa onu kullan
  if (cari_id) {
    const cari = getOne('SELECT fatura_no_prefix FROM cariler WHERE id = ?', [cari_id]);
    if (cari?.fatura_no_prefix) {
      const prefix = cari.fatura_no_prefix;
      const baseNum = parseInt(prefix.replace(/\D/g, '')) || 0;
      const rows = getAll('SELECT fatura_no FROM faturalar WHERE cari_id = ?', [cari_id]);
      let max = baseNum;
      for (const r of rows) {
        const m = /(\d+)\s*$/.exec(r.fatura_no || '');
        if (m) max = Math.max(max, parseInt(m[1], 10));
      }
      const nextNum = max + 1;
      const letters = prefix.replace(/\d/g, '');
      return letters + nextNum;
    }
  }
  // Default global numara
  const prefix = tur === 'satis' ? 'SAT' : 'AL';
  const rows = getAll('SELECT fatura_no FROM faturalar WHERE tur = ?', [tur]);
  let max = 0;
  for (const r of rows) {
    const m = /(\d+)\s*$/.exec(r.fatura_no || '');
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return prefix + '-' + String(max + 1).padStart(4, '0');
};
  H["faturalar:getir"] = (_, f) => {
  let sql = `
    SELECT f.*, c.ad as cari_ad
    FROM faturalar f
    LEFT JOIN cariler c ON c.id = f.cari_id
  `;
  const params = [];
  const conds = [];
  if (f?.tur === 'irsaliye')   { conds.push("f.belge_turu = 'irsaliye'"); }
  else if (f?.tur === 'teklif'){ conds.push("f.belge_turu = 'teklif'"); }
  else if (f?.tur)             { conds.push('f.tur = ?'); params.push(f.tur); conds.push("(f.belge_turu IS NULL OR f.belge_turu = 'fatura')"); }
  else                         { conds.push("(f.belge_turu IS NULL OR f.belge_turu != 'teklif')"); }
  if (f?.cari_id) { conds.push('f.cari_id = ?'); params.push(f.cari_id); }
  if (f?.bas)     { conds.push('f.tarih >= ?'); params.push(f.bas); }
  if (f?.bit)     { conds.push('f.tarih <= ?'); params.push(f.bit); }
  if (conds.length) sql += ' WHERE ' + conds.join(' AND ');
  sql += ' ORDER BY f.tarih DESC, f.id DESC';
  return getAll(sql, params);
};
  H["fatura:getir"] = (_, id) => {
  const fatura = getOne(`
    SELECT f.*, c.ad as cari_ad, c.vergi_no as cari_vergi_no, c.adres as cari_adres, c.telefon as cari_tel
    FROM faturalar f LEFT JOIN cariler c ON c.id = f.cari_id
    WHERE f.id = ?
  `, [id]);
  if (!fatura) return null;
  fatura.kalemler = getAll('SELECT * FROM fatura_kalemleri WHERE fatura_id = ? ORDER BY id', [id]);
  return fatura;
};
  H["fatura:ekle"] = (_, d) => {
  if (!d.kalemler?.length) throw new Error('En az bir kalem girilmelidir.');
  const toplam = d.kalemler.reduce((s, k) => s + Math.round(k.miktar * k.birim_fiyat), 0);

  const indirim = Math.abs(d.indirim ?? 0);
  const grandToplam = Math.max(0, toplam - indirim);

  const belge_turu = ['irsaliye', 'teklif'].includes(d.belge_turu) ? d.belge_turu : 'fatura';
  const stokEtkiler = belge_turu !== 'teklif';   // teklif stoğa dokunmaz
  const cariEtkiler = belge_turu === 'fatura';   // sadece fatura cariye işler

  const fatura = insertAndGet('faturalar',
    'INSERT INTO faturalar (fatura_no, tur, tarih, cari_id, para_birimi, toplam, indirim, aciklama, durum, belge_turu, vade) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [d.fatura_no, d.tur, d.tarih,
     d.cari_id ? Number(d.cari_id) : null,
     d.para_birimi, toplam, indirim, d.aciklama ?? '', 'acik', belge_turu, d.vade ?? '']
  );

  for (const k of d.kalemler) {
    const kt = Math.round(k.miktar * k.birim_fiyat);
    run('INSERT INTO fatura_kalemleri (fatura_id, aciklama, birim, marka, miktar, birim_fiyat, toplam, stok_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [fatura.id, k.aciklama, k.birim ?? 'Adet', k.marka ?? '', k.miktar, k.birim_fiyat, kt, k.stok_id ?? null]);
    if (k.stok_id && stokEtkiler) {
      const stok = getOne('SELECT * FROM stoklar WHERE id = ?', [k.stok_id]);
      if (stok) {
        const isGiris = d.tur === 'alis';
        const yeni = isGiris ? stok.mevcut_miktar + k.miktar : stok.mevcut_miktar - k.miktar;
        run('UPDATE stoklar SET mevcut_miktar = ? WHERE id = ?', [yeni, k.stok_id]);
        run('INSERT INTO stok_hareketleri (stok_id, tarih, tur, miktar, onceki_miktar, sonraki_miktar, fatura_id, aciklama) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [k.stok_id, d.tarih, isGiris ? 'giris' : 'cikis', k.miktar, stok.mevcut_miktar, yeni, fatura.id, d.fatura_no]);
      }
    }
  }

  if (fatura.cari_id && cariEtkiler) {
    const cariTur = d.tur === 'satis' ? 'borc' : 'alacak';
    run('INSERT INTO cari_hareketleri (cari_id, tarih, tur, tutar, para_birimi, aciklama, belge_no, kaynak) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [fatura.cari_id, fatura.tarih, cariTur, grandToplam, fatura.para_birimi, fatura.aciklama, fatura.fatura_no, 'fatura']);
    const alan = fatura.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
    const cari = getOne('SELECT * FROM cariler WHERE id = ?', [fatura.cari_id]);
    const delta = cariTur === 'borc' ? grandToplam : -grandToplam;
    run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + delta, fatura.cari_id]);
  }

  saveDb();
  return fatura;
};
  H["fatura:guncelle"] = (_, id, d) => {
  const eski = getOne('SELECT * FROM faturalar WHERE id = ?', [id]);
  if (!eski) throw new Error('Fatura bulunamadı.');
  const belge_turu = eski.belge_turu ?? 'fatura';

  // Eski cari etkisini geri al (yalnızca fatura ise — irsaliye cariye işlememişti)
  if (eski.cari_id && belge_turu !== 'irsaliye') {
    const eskiGrand = Math.max(0, eski.toplam - (eski.indirim ?? 0));
    const eskiCariTur = eski.tur === 'satis' ? 'borc' : 'alacak';
    const alan = eski.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
    const cari = getOne('SELECT * FROM cariler WHERE id = ?', [eski.cari_id]);
    const geriDelta = eskiCariTur === 'borc' ? -eskiGrand : eskiGrand;
    run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + geriDelta, eski.cari_id]);
    run('DELETE FROM cari_hareketleri WHERE belge_no = ? AND kaynak = ?', [eski.fatura_no, 'fatura']);
  }

  // Eski stok etkisini geri al
  if (eski.tur === 'alis' || eski.tur === 'satis') {
    const eskiKalemler = getAll('SELECT * FROM fatura_kalemleri WHERE fatura_id = ?', [id]);
    for (const k of eskiKalemler) {
      if (k.stok_id) {
        const stok = getOne('SELECT * FROM stoklar WHERE id = ?', [k.stok_id]);
        if (stok) {
          const geri = eski.tur === 'alis'
            ? stok.mevcut_miktar - k.miktar
            : stok.mevcut_miktar + k.miktar;
          run('UPDATE stoklar SET mevcut_miktar = ? WHERE id = ?', [geri, k.stok_id]);
        }
      }
    }
    run('DELETE FROM stok_hareketleri WHERE fatura_id = ?', [id]);
  }

  const yeniToplam = d.kalemler.reduce((s, k) => s + Math.round(k.miktar * k.birim_fiyat), 0);
  const yeniIndirim = Math.abs(d.indirim ?? 0);
  const yeniGrand = Math.max(0, yeniToplam - yeniIndirim);

  run('UPDATE faturalar SET fatura_no=?, tur=?, tarih=?, cari_id=?, para_birimi=?, toplam=?, indirim=?, aciklama=?, vade=? WHERE id=?',
    [d.fatura_no, d.tur, d.tarih,
     d.cari_id ? Number(d.cari_id) : null,
     d.para_birimi, yeniToplam, yeniIndirim, d.aciklama ?? '', d.vade ?? '', id]);

  run('DELETE FROM fatura_kalemleri WHERE fatura_id = ?', [id]);
  for (const k of d.kalemler) {
    const kt = Math.round(k.miktar * k.birim_fiyat);
    run('INSERT INTO fatura_kalemleri (fatura_id, aciklama, birim, marka, miktar, birim_fiyat, toplam, stok_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, k.aciklama, k.birim ?? 'Adet', k.marka ?? '', k.miktar, k.birim_fiyat, kt, k.stok_id ?? null]);
    // Yeni stok etkisini uygula
    if (k.stok_id && (d.tur === 'alis' || d.tur === 'satis')) {
      const stok = getOne('SELECT * FROM stoklar WHERE id = ?', [k.stok_id]);
      if (stok) {
        const giris = d.tur === 'alis';
        const yeni = giris ? stok.mevcut_miktar + k.miktar : stok.mevcut_miktar - k.miktar;
        run('UPDATE stoklar SET mevcut_miktar = ? WHERE id = ?', [yeni, k.stok_id]);
        run('INSERT INTO stok_hareketleri (stok_id, tarih, tur, miktar, onceki_miktar, sonraki_miktar, fatura_id, aciklama) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [k.stok_id, d.tarih, giris ? 'giris' : 'cikis', k.miktar, stok.mevcut_miktar, yeni, id, d.fatura_no]);
      }
    }
  }

  if (d.cari_id && belge_turu !== 'irsaliye') {
    const cariTur = d.tur === 'satis' ? 'borc' : 'alacak';
    run('INSERT INTO cari_hareketleri (cari_id, tarih, tur, tutar, para_birimi, aciklama, belge_no, kaynak) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [Number(d.cari_id), d.tarih, cariTur, yeniGrand, d.para_birimi, d.aciklama, d.fatura_no, 'fatura']);
    const alan = d.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
    const cari = getOne('SELECT * FROM cariler WHERE id = ?', [Number(d.cari_id)]);
    const delta = cariTur === 'borc' ? yeniGrand : -yeniGrand;
    run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + delta, Number(d.cari_id)]);
  }

  saveDb();
  return true;
};
  H["stoklar:getir"] = () =>
  getAll('SELECT s.*, g.ad AS grup_ad FROM stoklar s LEFT JOIN stok_gruplan g ON g.id = s.grup_id ORDER BY s.ad');
  H["stoklar:ekle"] = (_, d) => {
  const r = insertAndGet('stoklar',
    'INSERT INTO stoklar (kod, ad, barkod, birim, grup_id, mevcut_miktar, min_miktar, alis_fiyat, satis_fiyat, para_birimi, aciklama) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [d.kod ?? '', d.ad, d.barkod ?? '', d.birim ?? 'Pcs', d.grup_id || null, d.mevcut_miktar ?? 0, d.min_miktar ?? 0,
     d.alis_fiyat ?? 0, d.satis_fiyat ?? 0, d.para_birimi ?? 'USD', d.aciklama ?? '']
  );
  // Açılış miktarı varsa hareket olarak kaydet
  if ((d.mevcut_miktar ?? 0) > 0) {
    run('INSERT INTO stok_hareketleri (stok_id, tarih, tur, miktar, onceki_miktar, sonraki_miktar, aciklama) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [r.id, new Date().toISOString().split('T')[0], 'giris', d.mevcut_miktar, 0, d.mevcut_miktar, 'Açılış miktarı']);
  }
  saveDb();
  return r;
};
  H["stoklar:import"] = (_, { satirlar }) => {
  let eklenen = 0;
  for (const s of (satirlar || [])) {
    if (!s.ad || !String(s.ad).trim()) continue;
    const miktar = Number(s.mevcut_miktar) || 0;
    const r = insertAndGet('stoklar',
      'INSERT INTO stoklar (kod, ad, barkod, birim, grup_id, mevcut_miktar, min_miktar, alis_fiyat, satis_fiyat, para_birimi, aciklama) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [s.kod ?? '', String(s.ad).trim(), '', s.birim || 'Pcs', s.grup_id || null, miktar, 0,
       Number(s.alis_fiyat) || 0, Number(s.satis_fiyat) || 0, s.para_birimi || 'USD', '']);
    if (miktar > 0) {
      run('INSERT INTO stok_hareketleri (stok_id, tarih, tur, miktar, onceki_miktar, sonraki_miktar, aciklama) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [r.id, new Date().toISOString().split('T')[0], 'giris', miktar, 0, miktar, 'Excel açılış miktarı']);
    }
    eklenen++;
  }
  saveDb();
  return { ok: true, eklenen };
};
  H["stoklar:guncelle"] = (_, id, d) => {
  // mevcut_miktar düzenlemesini stok hareketi olarak işle (manuel düzeltme)
  const eski = getOne('SELECT mevcut_miktar FROM stoklar WHERE id = ?', [id]);
  run('UPDATE stoklar SET kod=?, ad=?, barkod=?, birim=?, grup_id=?, mevcut_miktar=?, min_miktar=?, alis_fiyat=?, satis_fiyat=?, para_birimi=?, aciklama=?, kategori=? WHERE id=?',
    [d.kod ?? '', d.ad, d.barkod ?? '', d.birim ?? 'Pcs', d.grup_id || null, d.mevcut_miktar ?? 0, d.min_miktar ?? 0,
     d.alis_fiyat ?? 0, d.satis_fiyat ?? 0, d.para_birimi ?? 'USD', d.aciklama ?? '', '', id]);
  if (eski && eski.mevcut_miktar !== (d.mevcut_miktar ?? 0)) {
    const fark = (d.mevcut_miktar ?? 0) - eski.mevcut_miktar;
    run('INSERT INTO stok_hareketleri (stok_id, tarih, tur, miktar, onceki_miktar, sonraki_miktar, aciklama) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, new Date().toISOString().split('T')[0], fark > 0 ? 'giris' : 'cikis', Math.abs(fark),
       eski.mevcut_miktar, d.mevcut_miktar ?? 0, 'Kart düzenleme — miktar düzeltmesi']);
  }
  saveDb();
  return true;
};
  H["stok:hareket:ekle"] = (_, d) => {
  const stok = getOne('SELECT * FROM stoklar WHERE id = ?', [d.stok_id]);
  if (!stok) throw new Error('Stok bulunamadı');
  const miktar = Number(d.miktar);
  if (!miktar || miktar <= 0) throw new Error('Miktar sıfırdan büyük olmalıdır');
  const onceki = stok.mevcut_miktar;
  let sonraki, tur, etiket;
  if (d.tur === 'sayim') {
    sonraki = miktar;                 // sayımda miktar = yeni fiili stok
    tur = sonraki >= onceki ? 'giris' : 'cikis';
    etiket = d.aciklama?.trim() || 'Sayım düzeltmesi';
  } else if (d.tur === 'fire') {
    sonraki = onceki - miktar;
    tur = 'cikis';
    etiket = d.aciklama?.trim() || 'Fire / Zayi';
  } else if (d.tur === 'cikis') {
    sonraki = onceki - miktar;
    tur = 'cikis';
    etiket = d.aciklama?.trim() || 'Manuel çıkış';
  } else {
    sonraki = onceki + miktar;
    tur = 'giris';
    etiket = d.aciklama?.trim() || 'Manuel giriş';
  }
  run('UPDATE stoklar SET mevcut_miktar = ? WHERE id = ?', [sonraki, stok.id]);
  run('INSERT INTO stok_hareketleri (stok_id, tarih, tur, miktar, onceki_miktar, sonraki_miktar, aciklama) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [stok.id, d.tarih || new Date().toISOString().split('T')[0], tur, Math.abs(sonraki - onceki), onceki, sonraki, etiket]);
  saveDb();
  return true;
};
  H["stok:hareket:sil"] = (_, id) => {
  const h = getOne('SELECT * FROM stok_hareketleri WHERE id = ?', [id]);
  if (!h) return false;
  if (h.fatura_id) throw new Error('Faturaya bağlı hareket buradan silinemez — faturayı düzenleyin/silin.');
  const stok = getOne('SELECT * FROM stoklar WHERE id = ?', [h.stok_id]);
  if (stok) {
    const geri = h.tur === 'giris' ? stok.mevcut_miktar - h.miktar : stok.mevcut_miktar + h.miktar;
    run('UPDATE stoklar SET mevcut_miktar = ? WHERE id = ?', [geri, stok.id]);
  }
  run('DELETE FROM stok_hareketleri WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["stok:deger"] = () => {
  const stoklar = getAll('SELECT * FROM stoklar');
  const ozet = {};
  stoklar.forEach(s => {
    const pb = s.para_birimi || 'USD';
    if (!ozet[pb]) ozet[pb] = { maliyet: 0, satis: 0, kalem: 0 };
    ozet[pb].maliyet += (s.mevcut_miktar || 0) * (s.alis_fiyat || 0);
    ozet[pb].satis   += (s.mevcut_miktar || 0) * (s.satis_fiyat || 0);
    ozet[pb].kalem   += 1;
  });
  return ozet;
};
  H["stoklar:sil"] = (_, id) => {
  run('DELETE FROM stoklar WHERE id = ?', [id]);
  run('DELETE FROM stok_hareketleri WHERE stok_id = ?', [id]);
  saveDb();
  return true;
};
  H["stok:hareketler"] = (_, stokId) =>
  getAll(`
    SELECT sh.*, f.fatura_no
    FROM stok_hareketleri sh
    LEFT JOIN faturalar f ON f.id = sh.fatura_id
    WHERE sh.stok_id = ?
    ORDER BY sh.tarih DESC, sh.id DESC
  `, [stokId]);
  H["fatura:sil"] = (_, id) => {
  const fatura = getOne('SELECT * FROM faturalar WHERE id = ?', [id]);
  if (!fatura) return false;

  // Cari bakiyesi yalnızca 'fatura' belge türünde işlenmişti (irsaliye/teklif cariye dokunmaz);
  // sadece onda geri al. Cari silinmiş olabilir → null kontrolü.
  if (fatura.cari_id && fatura.belge_turu === 'fatura') {
    const cari = getOne('SELECT * FROM cariler WHERE id = ?', [fatura.cari_id]);
    if (cari) {
      const grandToplam = Math.max(0, fatura.toplam - (fatura.indirim ?? 0));
      const cariTur = fatura.tur === 'satis' ? 'borc' : 'alacak';
      const alan = fatura.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
      const delta = cariTur === 'borc' ? -grandToplam : grandToplam;
      run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + delta, fatura.cari_id]);
    }
    run("DELETE FROM cari_hareketleri WHERE belge_no=? AND kaynak='fatura'", [fatura.fatura_no]);
  }

  if (fatura.tur === 'alis' || fatura.tur === 'satis') {
    const kalemler = getAll('SELECT * FROM fatura_kalemleri WHERE fatura_id = ?', [id]);
    for (const k of kalemler) {
      if (k.stok_id) {
        const stok = getOne('SELECT * FROM stoklar WHERE id = ?', [k.stok_id]);
        if (stok) {
          const geri = fatura.tur === 'alis'
            ? stok.mevcut_miktar - k.miktar
            : stok.mevcut_miktar + k.miktar;
          run('UPDATE stoklar SET mevcut_miktar = ? WHERE id = ?', [geri, k.stok_id]);
        }
      }
    }
    run('DELETE FROM stok_hareketleri WHERE fatura_id = ?', [id]);
  }

  run('DELETE FROM fatura_kalemleri WHERE fatura_id = ?', [id]);
  run('DELETE FROM faturalar WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["fatura:faturalandir"] = (_, id) => {
  const f = getOne('SELECT * FROM faturalar WHERE id = ?', [id]);
  if (!f) throw new Error('Belge bulunamadı.');
  if (f.belge_turu !== 'irsaliye') throw new Error('Zaten faturalandırılmış.');
  if (!f.cari_id) throw new Error('Cari seçilmeden faturalandırılamaz — önce düzenleyin.');

  run("UPDATE faturalar SET belge_turu = 'fatura' WHERE id = ?", [id]);

  const grandToplam = Math.max(0, f.toplam - (f.indirim ?? 0));
  const cariTur = f.tur === 'satis' ? 'borc' : 'alacak';
  const alan = f.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
  run('INSERT INTO cari_hareketleri (cari_id, tarih, tur, tutar, para_birimi, aciklama, belge_no, kaynak) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [f.cari_id, f.tarih, cariTur, grandToplam, f.para_birimi, f.aciklama, f.fatura_no, 'fatura']);
  const cari = getOne('SELECT * FROM cariler WHERE id = ?', [f.cari_id]);
  const delta = cariTur === 'borc' ? grandToplam : -grandToplam;
  run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + delta, f.cari_id]);

  saveDb();
  return true;
};
  H["fatura:teklif:donustur"] = (_, id, hedef) => {
  const f = getOne('SELECT * FROM faturalar WHERE id = ?', [id]);
  if (!f) throw new Error('Belge bulunamadı.');
  if (f.belge_turu !== 'teklif') throw new Error('Bu belge teklif değil.');
  const yeniTur = hedef === 'irsaliye' ? 'irsaliye' : 'fatura';

  run('UPDATE faturalar SET belge_turu = ? WHERE id = ?', [yeniTur, id]);

  // Stok etkisi (her iki hedefte de uygulanır)
  const kalemler = getAll('SELECT * FROM fatura_kalemleri WHERE fatura_id = ?', [id]);
  for (const k of kalemler) {
    if (k.stok_id) {
      const stok = getOne('SELECT * FROM stoklar WHERE id = ?', [k.stok_id]);
      if (stok) {
        const giris = f.tur === 'alis';
        const yeni = giris ? stok.mevcut_miktar + k.miktar : stok.mevcut_miktar - k.miktar;
        run('UPDATE stoklar SET mevcut_miktar = ? WHERE id = ?', [yeni, k.stok_id]);
        run('INSERT INTO stok_hareketleri (stok_id, tarih, tur, miktar, onceki_miktar, sonraki_miktar, fatura_id, aciklama) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [k.stok_id, f.tarih, giris ? 'giris' : 'cikis', k.miktar, stok.mevcut_miktar, yeni, id, f.fatura_no]);
      }
    }
  }

  // Cari etkisi (sadece fatura hedefinde)
  if (yeniTur === 'fatura' && f.cari_id) {
    const grandToplam = Math.max(0, f.toplam - (f.indirim ?? 0));
    const cariTur = f.tur === 'satis' ? 'borc' : 'alacak';
    const alan = f.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
    run('INSERT INTO cari_hareketleri (cari_id, tarih, tur, tutar, para_birimi, aciklama, belge_no, kaynak) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [f.cari_id, f.tarih, cariTur, grandToplam, f.para_birimi, f.aciklama, f.fatura_no, 'fatura']);
    const cari = getOne('SELECT * FROM cariler WHERE id = ?', [f.cari_id]);
    const delta = cariTur === 'borc' ? grandToplam : -grandToplam;
    run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + delta, f.cari_id]);
  }

  saveDb();
  return true;
};
  H["rapor:yaslandirma"] = () => {
  const bugun = new Date(); bugun.setHours(0,0,0,0);
  const faturalar = getAll(`
    SELECT f.*, c.ad as cari_ad FROM faturalar f LEFT JOIN cariler c ON c.id = f.cari_id
    WHERE (f.belge_turu IS NULL OR f.belge_turu = 'fatura') AND f.cari_id IS NOT NULL
      AND (COALESCE(f.odenen,0) < (f.toplam - COALESCE(f.indirim,0)) - 0.001)
    ORDER BY f.vade ASC, f.tarih ASC`);
  return faturalar.map(f => {
    const kalan = Math.max(0, f.toplam - (f.indirim || 0) - (f.odenen || 0));
    let gecikme = null;
    const vadeStr = f.vade || '';
    if (vadeStr) {
      const v = new Date(vadeStr); v.setHours(0,0,0,0);
      gecikme = Math.round((bugun - v) / 86400000); // pozitif = gün gecikmiş
    }
    let kova = 'vadesiz';
    if (gecikme !== null) {
      if (gecikme < 0)        kova = 'gelecek';
      else if (gecikme <= 30) kova = '0-30';
      else if (gecikme <= 60) kova = '30-60';
      else                    kova = '60+';
    }
    return { id: f.id, fatura_no: f.fatura_no, tur: f.tur, cari_ad: f.cari_ad,
             para_birimi: f.para_birimi, tarih: f.tarih, vade: vadeStr, kalan, gecikme, kova };
  });
};
  H["rapor:kategori"] = (_, { bas, bit }) => {
  const where = [], params = [];
  if (bas) { where.push('h.tarih >= ?'); params.push(bas); }
  if (bit) { where.push('h.tarih <= ?'); params.push(bit); }
  const ws = where.length ? 'AND ' + where.join(' AND ') : '';
  const rows = getAll(`
    SELECT k.ad as kategori, k.tur as kat_tur, h.tur as hareket_tur, h.pb as para_birimi, SUM(h.tutar) as toplam, COUNT(*) as adet
    FROM (
      SELECT kh.kategori_id as kategori_id, kh.tur as tur, kh.tutar as tutar, ka.para_birimi as pb, kh.tarih as tarih
      FROM kasa_hareketleri kh JOIN kasalar ka ON ka.id = kh.kasa_id WHERE kh.kategori_id IS NOT NULL
      UNION ALL
      SELECT bh.kategori_id as kategori_id, bh.tur as tur, bh.tutar as tutar, b.para_birimi as pb, bh.tarih as tarih
      FROM banka_hareketleri bh JOIN banka_hesaplari b ON b.id = bh.hesap_id WHERE bh.kategori_id IS NOT NULL
    ) h
    JOIN kategoriler k ON k.id = h.kategori_id
    WHERE 1=1 ${ws}
    GROUP BY k.id, h.pb
    ORDER BY k.tur, k.ad
  `, params);
  return rows;
};
  H["fatura:tahsilat"] = (_, d) => {
  const f = getOne('SELECT * FROM faturalar WHERE id = ?', [d.fatura_id]);
  if (!f) throw new Error('Fatura bulunamadı.');
  if (!f.cari_id) throw new Error('Carisi olmayan faturaya tahsilat işlenemez.');
  const tutar = Number(d.tutar);
  if (!tutar || tutar <= 0) throw new Error('Tutar sıfırdan büyük olmalıdır.');

  const grand = Math.max(0, f.toplam - (f.indirim ?? 0));
  const kalan = grand - (f.odenen ?? 0);
  if (tutar > kalan + 0.001) throw new Error(`Kalan tutardan fazla giremezsiniz. Kalan: ${kalan}`);

  // Satış → müşteriden tahsilat (giriş). Alış → tedarikçiye ödeme (çıkış).
  const tahsilatMi = f.tur === 'satis';
  const aciklama = `${tahsilatMi ? 'Tahsilat' : 'Ödeme'} — Fatura ${f.fatura_no}`;

  if (d.odeme_turu === 'banka' && d.kaynak_id) {
    const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [Number(d.kaynak_id)]);
    if (!hesap) throw new Error('Banka hesabı bulunamadı.');
    const tur = tahsilatMi ? 'giris' : 'cikis';
    run('INSERT INTO banka_hareketleri (hesap_id, tarih, tur, tutar, aciklama, belge_no, cari_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [hesap.id, d.tarih, tur, tutar, aciklama, f.fatura_no, f.cari_id]);
    run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [hesap.bakiye + (tahsilatMi ? tutar : -tutar), hesap.id]);
  } else if (d.kaynak_id) {
    const kasa = getOne('SELECT * FROM kasalar WHERE id = ?', [Number(d.kaynak_id)]);
    if (!kasa) throw new Error('Kasa bulunamadı.');
    const tur = tahsilatMi ? 'tahsilat' : 'odeme';
    run('INSERT INTO kasa_hareketleri (kasa_id, tarih, tur, tutar, aciklama, belge_no, cari_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [kasa.id, d.tarih, tur, tutar, aciklama, f.fatura_no, f.cari_id]);
    run('UPDATE kasalar SET bakiye = ? WHERE id = ?', [kasa.bakiye + (tahsilatMi ? tutar : -tutar), kasa.id]);
  } else {
    throw new Error('Kasa/Banka seçilmedi.');
  }

  // Cari bakiyesi: tahsilatta cari alacak (borcu azalır), ödemede cari borç (alacağı azalır)
  const cariTur = tahsilatMi ? 'alacak' : 'borc';
  const alan = f.para_birimi === 'USD' ? 'bakiye_USD' : 'bakiye_IQD';
  const cari = getOne('SELECT * FROM cariler WHERE id = ?', [f.cari_id]);
  const delta = cariTur === 'alacak' ? -tutar : tutar;
  run(`UPDATE cariler SET ${alan} = ? WHERE id = ?`, [cari[alan] + delta, f.cari_id]);
  run('INSERT INTO cari_hareketleri (cari_id, tarih, tur, tutar, para_birimi, aciklama, belge_no, kaynak) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [f.cari_id, d.tarih, cariTur, tutar, f.para_birimi, aciklama, f.fatura_no, d.odeme_turu === 'banka' ? 'banka' : 'kasa']);

  const yeniOdenen = (f.odenen ?? 0) + tutar;
  const durum = yeniOdenen >= grand - 0.001 ? 'odendi' : 'kismi';
  run('UPDATE faturalar SET odenen = ?, durum = ? WHERE id = ?', [yeniOdenen, durum, f.id]);

  saveDb();
  return true;
};
  H["kategoriler:getir"] = (_, tur) => {
  if (tur) return getAll('SELECT * FROM kategoriler WHERE tur = ? ORDER BY ad', [tur]);
  return getAll('SELECT * FROM kategoriler ORDER BY tur, ad');
};
  H["personeller:getir"] = () => {
  const personeller = getAll('SELECT p.*, pr.ad AS proje_ad FROM personeller p LEFT JOIN projeler pr ON pr.id = p.proje_id ORDER BY p.ad, p.soyad');
  return personeller.map(p => {
    const alacak = getOne("SELECT COALESCE(SUM(tutar),0) as t FROM personel_hareketleri WHERE personel_id=? AND tur='alacak'", [p.id])?.t || 0;
    const borc   = getOne("SELECT COALESCE(SUM(tutar),0) as t FROM personel_hareketleri WHERE personel_id=? AND tur='borc'",   [p.id])?.t || 0;
    return { ...p, alacak, borc, net_alacak: alacak - borc };
  });
};
  H["personeller:ekle"] = (_, d) => {
  const r = insertAndGet('personeller',
    'INSERT INTO personeller (ad, soyad, pozisyon, telefon, ise_giris, maas, para_birimi, durum, proje_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [d.ad, d.soyad ?? '', d.pozisyon ?? '', d.telefon ?? '', d.ise_giris ?? '', d.maas ?? 0, d.para_birimi ?? 'USD', d.durum ?? 'aktif', d.proje_id || null]
  );
  saveDb();
  return r;
};
  H["personeller:import"] = (_, { satirlar }) => {
  let eklenen = 0;
  for (const s of (satirlar || [])) {
    if (!s.ad || !String(s.ad).trim()) continue;
    insertAndGet('personeller',
      'INSERT INTO personeller (ad, soyad, pozisyon, telefon, ise_giris, maas, para_birimi, durum, proje_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [String(s.ad).trim(), s.soyad ?? '', s.pozisyon ?? '', s.telefon ?? '', s.ise_giris ?? '',
       Number(s.maas) || 0, s.para_birimi || 'USD', 'aktif', s.proje_id || null]);
    eklenen++;
  }
  saveDb();
  return { ok: true, eklenen };
};
  H["personeller:guncelle"] = (_, id, d) => {
  run('UPDATE personeller SET ad=?, soyad=?, pozisyon=?, telefon=?, ise_giris=?, maas=?, para_birimi=?, durum=?, proje_id=? WHERE id=?',
    [d.ad, d.soyad ?? '', d.pozisyon ?? '', d.telefon ?? '', d.ise_giris ?? '', d.maas ?? 0, d.para_birimi ?? 'USD', d.durum ?? 'aktif', d.proje_id || null, id]);
  saveDb();
  return getOne('SELECT * FROM personeller WHERE id = ?', [id]);
};
  H["personeller:sil"] = (_, id) => {
  const n = getOne('SELECT COUNT(*) as n FROM maas_odemeleri WHERE personel_id = ?', [id]).n;
  if (n > 0) throw new Error('Bu personelin ödeme kaydı var, silinemez.');
  run('DELETE FROM personeller WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["maas:odemeleri:getir"] = (_, f) => {
  let sql = `
    SELECT mo.*, p.ad as personel_ad, p.soyad as personel_soyad, p.pozisyon
    FROM maas_odemeleri mo
    JOIN personeller p ON p.id = mo.personel_id
  `;
  const params = [];
  const conds = [];
  if (f?.personel_id) { conds.push('mo.personel_id = ?'); params.push(f.personel_id); }
  if (f?.donem)       { conds.push('mo.donem = ?');       params.push(f.donem); }
  if (conds.length) sql += ' WHERE ' + conds.join(' AND ');
  sql += ' ORDER BY mo.tarih DESC, mo.id DESC';
  return getAll(sql, params);
};
  H["maas:odeme:ekle"] = (_, d) => {
  const personel = getOne('SELECT * FROM personeller WHERE id = ?', [d.personel_id]);
  if (!personel) throw new Error('Personel bulunamadı.');

  const brut = Number(d.brut) || 0;
  const kesinti = Number(d.kesinti) || 0;
  const prim = Number(d.prim) || 0;
  const net = Math.max(0, brut + prim - kesinti);

  const odeme = insertAndGet('maas_odemeleri',
    'INSERT INTO maas_odemeleri (personel_id, donem, tarih, brut, kesinti, prim, kesinti_neden, net, para_birimi, odeme_turu, kaynak_id, aciklama, donem_bas, donem_bit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [d.personel_id, d.donem, d.tarih, brut, kesinti, prim, d.kesinti_neden ?? '', net,
     d.para_birimi ?? 'USD', d.odeme_turu ?? 'kasa',
     d.kaynak_id ? Number(d.kaynak_id) : null, d.aciklama ?? '', d.donem_bas ?? '', d.donem_bit ?? '']
  );

  const belgeNo = `MAA-${String(odeme.id).padStart(4, '0')}`;
  const donemMetin = (d.donem_bas && d.donem_bit) ? `${d.donem_bas} – ${d.donem_bit}` : d.donem;
  const aciklama = `Maaş — ${personel.ad} ${personel.soyad} (${donemMetin})`;

  if (d.odeme_turu === 'banka' && d.kaynak_id) {
    const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [Number(d.kaynak_id)]);
    if (hesap) {
      run('INSERT INTO banka_hareketleri (hesap_id, tarih, tur, tutar, aciklama, belge_no) VALUES (?, ?, ?, ?, ?, ?)',
        [hesap.id, d.tarih, 'cikis', net, aciklama, belgeNo]);
      run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [hesap.bakiye - net, hesap.id]);
    }
  } else if (d.kaynak_id) {
    const kasa = getOne('SELECT * FROM kasalar WHERE id = ?', [Number(d.kaynak_id)]);
    if (kasa) {
      run('INSERT INTO kasa_hareketleri (kasa_id, tarih, tur, tutar, aciklama, belge_no) VALUES (?, ?, ?, ?, ?, ?)',
        [kasa.id, d.tarih, 'odeme', net, aciklama, belgeNo]);
      run('UPDATE kasalar SET bakiye = ? WHERE id = ?', [kasa.bakiye - net, kasa.id]);
    }
  }

  run('INSERT INTO personel_hareketleri (personel_id, tarih, tur, tutar, kaynak, aciklama) VALUES (?,?,?,?,?,?)',
    [d.personel_id, d.tarih, 'borc', net, 'maas_odeme', aciklama]);

  saveDb();
  return odeme;
};
  H["maas:odeme:sil"] = (_, id) => {
  const odeme = getOne('SELECT * FROM maas_odemeleri WHERE id = ?', [id]);
  if (!odeme) return false;
  const belgeNo = `MAA-${String(id).padStart(4, '0')}`;

  if (odeme.odeme_turu === 'banka') {
    const bh = getOne('SELECT * FROM banka_hareketleri WHERE belge_no = ? ORDER BY id DESC LIMIT 1', [belgeNo]);
    if (bh) {
      const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [bh.hesap_id]);
      if (hesap) run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [hesap.bakiye + odeme.net, hesap.id]);
      run('DELETE FROM banka_hareketleri WHERE id = ?', [bh.id]);
    }
  } else {
    const kh = getOne('SELECT * FROM kasa_hareketleri WHERE belge_no = ? ORDER BY id DESC LIMIT 1', [belgeNo]);
    if (kh) {
      const kasa = getOne('SELECT * FROM kasalar WHERE id = ?', [kh.kasa_id]);
      if (kasa) run('UPDATE kasalar SET bakiye = ? WHERE id = ?', [kasa.bakiye + odeme.net, kasa.id]);
      run('DELETE FROM kasa_hareketleri WHERE id = ?', [kh.id]);
    }
  }

  run("DELETE FROM personel_hareketleri WHERE id=(SELECT id FROM personel_hareketleri WHERE kaynak='maas_odeme' AND tutar=? AND tarih=? AND personel_id=? AND tur='borc' ORDER BY id DESC LIMIT 1)",
    [odeme.net, odeme.tarih, odeme.personel_id]);
  run('DELETE FROM maas_odemeleri WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["puantaj:getir"] = (_, personel_id, yil, ay) =>
  getAll('SELECT gun, durum, COALESCE(mesai_saat,0) as mesai_saat FROM puantaj WHERE personel_id = ? AND yil = ? AND ay = ? ORDER BY gun',
    [personel_id, yil, ay]);
  H["puantaj:guncelle"] = (_, personel_id, yil, ay, gun, durum) => {
  if (durum === '') {
    run('DELETE FROM puantaj WHERE personel_id = ? AND yil = ? AND ay = ? AND gun = ?',
      [personel_id, yil, ay, gun]);
  } else {
    run('INSERT OR IGNORE INTO puantaj (personel_id, yil, ay, gun, durum, mesai_saat) VALUES (?,?,?,?,?,0)',
      [personel_id, yil, ay, gun, durum]);
    run('UPDATE puantaj SET durum=?, mesai_saat=0 WHERE personel_id=? AND yil=? AND ay=? AND gun=?',
      [durum, personel_id, yil, ay, gun]);
  }
  run("DELETE FROM personel_hareketleri WHERE personel_id=? AND yil=? AND ay=? AND gun=? AND kaynak IN ('puantaj','mesai')",
    [personel_id, yil, ay, gun]);
  if (durum === 'X' || durum === 'İ') {
    const p = getOne('SELECT maas FROM personeller WHERE id=?', [personel_id]);
    if (p && p.maas > 0) {
      const tarih = `${yil}-${String(ay).padStart(2,'0')}-${String(gun).padStart(2,'0')}`;
      run('INSERT INTO personel_hareketleri (personel_id, tarih, tur, tutar, kaynak, yil, ay, gun, aciklama) VALUES (?,?,?,?,?,?,?,?,?)',
        [personel_id, tarih, 'alacak', p.maas / 30, 'puantaj', yil, ay, gun,
         durum === 'X' ? 'Çalışma günü' : 'Ücretli izin']);
    }
  }
  cumaTatilleriniIsle(personel_id, yil, ay);
  saveDb();
  return true;
};
  H["puantaj:aralik:doldur"] = (_, personelIds, basStr, bitStr, durum) => {
  const gunler = [];
  const aylarSet = new Set();
  const bas = new Date(basStr + 'T00:00:00'), bit = new Date(bitStr + 'T00:00:00');
  for (let d = new Date(bas); d <= bit; d.setDate(d.getDate() + 1)) {
    gunler.push({ yil: d.getFullYear(), ay: d.getMonth() + 1, gun: d.getDate(), cuma: d.getDay() === 5 });
    aylarSet.add(`${d.getFullYear()}-${d.getMonth() + 1}`);
  }
  for (const pid of (personelIds || [])) {
    const p = getOne('SELECT maas FROM personeller WHERE id=?', [pid]);
    const maas = p ? p.maas : 0;
    for (const g of gunler) {
      // Temizlerken hepsi boş; doldururken Cuma → İ; ayın 31. günü ASLA sayılmaz (boş)
      const hedef = (durum === '' || g.gun === 31) ? '' : (g.cuma ? 'İ' : durum);
      if (hedef === '') {
        run('DELETE FROM puantaj WHERE personel_id=? AND yil=? AND ay=? AND gun=?', [pid, g.yil, g.ay, g.gun]);
      } else {
        run('INSERT OR IGNORE INTO puantaj (personel_id, yil, ay, gun, durum, mesai_saat) VALUES (?,?,?,?,?,0)', [pid, g.yil, g.ay, g.gun, hedef]);
        run('UPDATE puantaj SET durum=? WHERE personel_id=? AND yil=? AND ay=? AND gun=?', [hedef, pid, g.yil, g.ay, g.gun]);
      }
      run("DELETE FROM personel_hareketleri WHERE personel_id=? AND yil=? AND ay=? AND gun=? AND kaynak IN ('puantaj','mesai')", [pid, g.yil, g.ay, g.gun]);
      if ((hedef === 'X' || hedef === 'İ') && maas > 0) {
        const tarih = `${g.yil}-${String(g.ay).padStart(2,'0')}-${String(g.gun).padStart(2,'0')}`;
        run('INSERT INTO personel_hareketleri (personel_id, tarih, tur, tutar, kaynak, yil, ay, gun, aciklama) VALUES (?,?,?,?,?,?,?,?,?)',
          [pid, tarih, 'alacak', maas / 30, 'puantaj', g.yil, g.ay, g.gun, hedef === 'X' ? 'Çalışma günü' : 'Ücretli izin']);
      }
    }
    for (const am of aylarSet) { const [yy, mm] = am.split('-').map(Number); cumaTatilleriniIsle(pid, yy, mm); }
  }
  saveDb();
  return true;
};
  H["puantaj:mesai:guncelle"] = (_, personel_id, yil, ay, gun, mesai_saat) => {
  run('UPDATE puantaj SET mesai_saat=? WHERE personel_id=? AND yil=? AND ay=? AND gun=?',
    [mesai_saat, personel_id, yil, ay, gun]);
  run("DELETE FROM personel_hareketleri WHERE personel_id=? AND yil=? AND ay=? AND gun=? AND kaynak='mesai'",
    [personel_id, yil, ay, gun]);
  if (mesai_saat > 0) {
    const p = getOne('SELECT maas FROM personeller WHERE id=?', [personel_id]);
    if (p && p.maas > 0) {
      const saatlik = (p.maas / 30) / 9;
      const tarih = `${yil}-${String(ay).padStart(2,'0')}-${String(gun).padStart(2,'0')}`;
      run('INSERT INTO personel_hareketleri (personel_id, tarih, tur, tutar, kaynak, yil, ay, gun, aciklama) VALUES (?,?,?,?,?,?,?,?,?)',
        [personel_id, tarih, 'alacak', mesai_saat * saatlik, 'mesai', yil, ay, gun,
         `Mesai (${mesai_saat} saat)`]);
    }
  }
  saveDb();
  return true;
};
  H["puantaj:toplu:ozet"] = (_, yil, ay) => {
  const personeller = getAll('SELECT p.*, pr.ad AS proje_ad FROM personeller p LEFT JOIN projeler pr ON pr.id = p.proje_id ORDER BY pr.ad, p.ad, p.soyad');
  personeller.forEach(p => cumaTatilleriniIsle(p.id, yil, ay));   // hafta tatillerini mutabık kıl
  saveDb();
  const isGunu = ayCalismaGunu(yil, ay);   // aydaki çalışma günü (Cuma hariç)
  return personeller.map(p => {
    const gunler = getAll(
      'SELECT gun, durum, COALESCE(mesai_saat,0) as mesai_saat FROM puantaj WHERE personel_id=? AND yil=? AND ay=? ORDER BY gun',
      [p.id, yil, ay]);
    const durumMap = {};
    const mesaiMap = {};
    gunler.forEach(g => {
      durumMap[g.gun] = g.durum;
      if (g.mesai_saat > 0) mesaiMap[g.gun] = g.mesai_saat;
    });
    const x  = gunler.filter(g => g.durum === 'X').length;
    const iz = gunler.filter(g => g.durum === 'İ').length;
    const g2 = gunler.filter(g => g.durum === 'G').length;
    const gunluk  = p.maas > 0 ? p.maas / 30 : 0;
    const saatlik = gunluk / 9;
    const mesaiToplamSaat = gunler.reduce((s, g) => s + (g.mesai_saat || 0), 0);
    const mesai_ucreti = mesaiToplamSaat * saatlik;
    // Sadece işaretli günler: X (çalıştı) + İ (izin)
    const odenenGun = x + iz;
    return { ...p, x_gun: x, i_gun: iz, g_gun: g2, gunluk, saatlik, cuma_gun: 0, odenen_gun: odenenGun,
             net_kazanc: odenenGun * gunluk + mesai_ucreti,
             mesai_saat_toplam: mesaiToplamSaat, mesai_ucreti, durumMap, mesaiMap };
  });
};
  H["personel:kasa:ode"] = (_, d) => {
  const personel = getOne('SELECT * FROM personeller WHERE id=?', [d.personel_id]);
  if (!personel) throw new Error('Personel bulunamadı');
  const kasa = getOne('SELECT * FROM kasalar WHERE id=?', [d.kasa_id]);
  if (!kasa) throw new Error('Kasa bulunamadı');
  if (!d.tutar || d.tutar <= 0) throw new Error('Tutar sıfırdan büyük olmalıdır');

  const adSoyad = `${personel.ad}${personel.soyad ? ' ' + personel.soyad : ''}`;
  const aciklama = d.aciklama?.trim() || `Personel Ödemesi: ${adSoyad}`;

  run('INSERT INTO kasa_hareketleri (kasa_id, tarih, tur, tutar, aciklama) VALUES (?,?,?,?,?)',
    [kasa.id, d.tarih, 'odeme', d.tutar, aciklama]);
  run('UPDATE kasalar SET bakiye=? WHERE id=?', [kasa.bakiye - d.tutar, kasa.id]);
  run('INSERT INTO personel_hareketleri (personel_id, tarih, tur, tutar, kaynak, aciklama) VALUES (?,?,?,?,?,?)',
    [personel.id, d.tarih, 'borc', d.tutar, 'kasa_odeme', aciklama]);

  saveDb();
  return true;
};
  H["personel:ekstre"] = (_, personel_id) => {
  const personel = getOne('SELECT * FROM personeller WHERE id = ?', [personel_id]);
  if (!personel) throw new Error('Personel bulunamadı');
  const hareketler = getAll(
    'SELECT tarih, tur, tutar, kaynak, aciklama FROM personel_hareketleri WHERE personel_id = ? ORDER BY tarih ASC, id ASC',
    [personel_id]);
  const alacak = hareketler.filter(h => h.tur === 'alacak').reduce((s, h) => s + h.tutar, 0);
  const borc   = hareketler.filter(h => h.tur === 'borc').reduce((s, h) => s + h.tutar, 0);
  return { personel, hareketler, alacak, borc, net: alacak - borc };
};
  H["personel:avans:ekle"] = (_, d) => {
  const personel = getOne('SELECT * FROM personeller WHERE id=?', [d.personel_id]);
  if (!personel) throw new Error('Personel bulunamadı');
  if (!d.tutar || d.tutar <= 0) throw new Error('Tutar sıfırdan büyük olmalıdır');

  const adSoyad = `${personel.ad}${personel.soyad ? ' ' + personel.soyad : ''}`;
  const aciklama = d.aciklama?.trim() || `Avans: ${adSoyad}`;

  if (d.odeme_turu === 'banka' && d.kaynak_id) {
    const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id=?', [Number(d.kaynak_id)]);
    if (!hesap) throw new Error('Banka hesabı bulunamadı');
    run('INSERT INTO banka_hareketleri (hesap_id, tarih, tur, tutar, aciklama) VALUES (?,?,?,?,?)',
      [hesap.id, d.tarih, 'cikis', d.tutar, aciklama]);
    run('UPDATE banka_hesaplari SET bakiye=? WHERE id=?', [hesap.bakiye - d.tutar, hesap.id]);
  } else if (d.kaynak_id) {
    const kasa = getOne('SELECT * FROM kasalar WHERE id=?', [Number(d.kaynak_id)]);
    if (!kasa) throw new Error('Kasa bulunamadı');
    run('INSERT INTO kasa_hareketleri (kasa_id, tarih, tur, tutar, aciklama) VALUES (?,?,?,?,?)',
      [kasa.id, d.tarih, 'odeme', d.tutar, aciklama]);
    run('UPDATE kasalar SET bakiye=? WHERE id=?', [kasa.bakiye - d.tutar, kasa.id]);
  }

  run('INSERT INTO personel_hareketleri (personel_id, tarih, tur, tutar, kaynak, aciklama) VALUES (?,?,?,?,?,?)',
    [personel.id, d.tarih, 'borc', d.tutar, 'avans', aciklama]);

  saveDb();
  return true;
};
  H["ortaklar:getir"] = () => {
  const ortaklar = getAll('SELECT * FROM ortaklar ORDER BY ad, soyad');
  return ortaklar.map(o => {
    const totals = getAll(
      'SELECT tur, para_birimi, SUM(tutar) as toplam FROM ortak_hareketleri WHERE ortak_id = ? GROUP BY tur, para_birimi',
      [o.id]
    );
    const net = {};
    totals.forEach(t => {
      if (!net[t.para_birimi]) net[t.para_birimi] = 0;
      if (t.tur === 'sermaye_girisi') net[t.para_birimi] += t.toplam;
      else net[t.para_birimi] -= t.toplam;
    });
    return { ...o, net };
  });
};
  H["ortaklar:ekle"] = (_, d) => {
  const row = insertAndGet('ortaklar',
    `INSERT INTO ortaklar (ad, soyad, telefon, email, hisse_orani, giris_tarihi, notlar, durum)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [d.ad, d.soyad||'', d.telefon||'', d.email||'', d.hisse_orani||0, d.giris_tarihi||'', d.notlar||'', d.durum||'aktif']);
  saveDb();
  return row;
};
  H["ortaklar:guncelle"] = (_, id, d) => {
  run(`UPDATE ortaklar SET ad=?, soyad=?, telefon=?, email=?, hisse_orani=?, giris_tarihi=?, notlar=?, durum=? WHERE id=?`,
    [d.ad, d.soyad||'', d.telefon||'', d.email||'', d.hisse_orani||0, d.giris_tarihi||'', d.notlar||'', d.durum||'aktif', id]);
  saveDb();
  return true;
};
  H["ortaklar:sil"] = (_, id) => {
  const count = getOne('SELECT COUNT(*) as n FROM ortak_hareketleri WHERE ortak_id = ?', [id]).n;
  if (count > 0) throw new Error('Bu ortağın hareketleri mevcut; önce hareketleri silin.');
  run('DELETE FROM ortaklar WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["ortak:hareketler:getir"] = (_, filter = {}) => {
  let q = `SELECT oh.*, o.ad as ortak_ad, o.soyad as ortak_soyad
    FROM ortak_hareketleri oh
    JOIN ortaklar o ON o.id = oh.ortak_id
    WHERE 1=1`;
  const params = [];
  if (filter.ortak_id) { q += ' AND oh.ortak_id = ?'; params.push(filter.ortak_id); }
  q += ' ORDER BY oh.tarih DESC, oh.id DESC';
  return getAll(q, params);
};
  H["ortak:hareket:ekle"] = (_, d) => {
  const ortak = getOne('SELECT * FROM ortaklar WHERE id = ?', [d.ortak_id]);
  if (!ortak) throw new Error('Ortak bulunamadı.');
  const girisMi = d.tur === 'sermaye_girisi';
  const turLabel = d.tur === 'sermaye_girisi' ? 'Sermaye Girişi' : d.tur === 'cekim' ? 'Çekim' : 'Kâr Dağılımı';
  const aciklama = d.aciklama || `${turLabel} — ${ortak.ad}${ortak.soyad ? ' ' + ortak.soyad : ''}`;

  run(`INSERT INTO ortak_hareketleri (ortak_id, tarih, tur, tutar, para_birimi, odeme_turu, kaynak_id, aciklama, belge_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '')`,
    [d.ortak_id, d.tarih, d.tur, d.tutar, d.para_birimi||'USD', d.odeme_turu||'kasa', d.kaynak_id||null, d.aciklama||'']);
  const newId = db.exec('SELECT last_insert_rowid() as id')[0].values[0][0];
  const belgeNo = `ORT-${String(newId).padStart(4, '0')}`;
  run('UPDATE ortak_hareketleri SET belge_no = ? WHERE id = ?', [belgeNo, newId]);

  if (d.odeme_turu === 'banka' && d.kaynak_id) {
    const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [d.kaynak_id]);
    if (!hesap) throw new Error('Banka hesabı bulunamadı.');
    run(`INSERT INTO banka_hareketleri (hesap_id, tarih, tur, tutar, aciklama, belge_no, ortak_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [hesap.id, d.tarih, girisMi ? 'giris' : 'cikis', d.tutar, aciklama, belgeNo, d.ortak_id]);
    run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?',
      [girisMi ? hesap.bakiye + d.tutar : hesap.bakiye - d.tutar, hesap.id]);
  } else if (d.kaynak_id) {
    const kasa = getOne('SELECT * FROM kasalar WHERE id = ?', [d.kaynak_id]);
    if (!kasa) throw new Error('Kasa bulunamadı.');
    run(`INSERT INTO kasa_hareketleri (kasa_id, tarih, tur, tutar, aciklama, belge_no, ortak_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [kasa.id, d.tarih, girisMi ? 'tahsilat' : 'odeme', d.tutar, aciklama, belgeNo, d.ortak_id]);
    run('UPDATE kasalar SET bakiye = ? WHERE id = ?',
      [girisMi ? kasa.bakiye + d.tutar : kasa.bakiye - d.tutar, kasa.id]);
  }
  saveDb();
  return true;
};
  H["ortak:hareket:sil"] = (_, id) => {
  const h = getOne('SELECT * FROM ortak_hareketleri WHERE id = ?', [id]);
  if (!h) return false;
  const girisMi = h.tur === 'sermaye_girisi';
  if (h.belge_no) {
    if (h.odeme_turu === 'banka') {
      const bh = getOne('SELECT * FROM banka_hareketleri WHERE belge_no = ? ORDER BY id DESC LIMIT 1', [h.belge_no]);
      if (bh) {
        const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [bh.hesap_id]);
        if (hesap) run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?',
          [girisMi ? hesap.bakiye - h.tutar : hesap.bakiye + h.tutar, hesap.id]);
        run('DELETE FROM banka_hareketleri WHERE id = ?', [bh.id]);
      }
    } else {
      const kh = getOne('SELECT * FROM kasa_hareketleri WHERE belge_no = ? ORDER BY id DESC LIMIT 1', [h.belge_no]);
      if (kh) {
        const kasa = getOne('SELECT * FROM kasalar WHERE id = ?', [kh.kasa_id]);
        if (kasa) run('UPDATE kasalar SET bakiye = ? WHERE id = ?',
          [girisMi ? kasa.bakiye - h.tutar : kasa.bakiye + h.tutar, kasa.id]);
        run('DELETE FROM kasa_hareketleri WHERE id = ?', [kh.id]);
      }
    }
  }
  run('DELETE FROM ortak_hareketleri WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["ayar:getir"] = (_, anahtar) => {
  const r = getOne('SELECT deger FROM ayarlar WHERE anahtar = ?', [anahtar]);
  return r ? r.deger : null;
};
  H["ayar:kaydet"] = (_, anahtar, deger) => {
  run('INSERT INTO ayarlar (anahtar, deger) VALUES (?, ?) ON CONFLICT(anahtar) DO UPDATE SET deger = excluded.deger',
    [anahtar, String(deger)]);
  saveDb();
  return true;
};
  H["rapor:mali"] = () => {
  const kuruRow = getOne("SELECT deger FROM ayarlar WHERE anahtar = 'usd_iqd_kuru'");
  const kur = parseFloat(kuruRow?.deger) || 1310;

  const kasalar  = getAll('SELECT * FROM kasalar ORDER BY para_birimi, ad');
  const bankalar = getAll('SELECT * FROM banka_hesaplari ORDER BY para_birimi, banka_adi');

  // Cari borç/alacak toplamları (para birimine göre)
  const cariler = getAll('SELECT bakiye_IQD, bakiye_USD FROM cariler');
  const cari = { borc_IQD: 0, alacak_IQD: 0, borc_USD: 0, alacak_USD: 0 };
  cariler.forEach(c => {
    if (c.bakiye_IQD > 0) cari.borc_IQD += c.bakiye_IQD; else cari.alacak_IQD += -c.bakiye_IQD;
    if (c.bakiye_USD > 0) cari.borc_USD += c.bakiye_USD; else cari.alacak_USD += -c.bakiye_USD;
  });

  // Aylık gelir/gider (kasa + banka)
  const ayBas = new Date(); ayBas.setDate(1);
  const ayBasStr = ayBas.toISOString().split('T')[0];
  const gelir = {}, gider = {};
  const ekle = (map, pb, v) => { map[pb] = (map[pb] || 0) + v; };
  getAll("SELECT kh.tur as tur, k.para_birimi as pb, SUM(kh.tutar) as t FROM kasa_hareketleri kh JOIN kasalar k ON k.id=kh.kasa_id WHERE kh.tarih >= ? GROUP BY kh.tur, k.para_birimi", [ayBasStr])
    .forEach(r => isGiris(r.tur) ? ekle(gelir, r.pb, r.t) : ekle(gider, r.pb, r.t));
  getAll("SELECT bh.tur as tur, b.para_birimi as pb, SUM(bh.tutar) as t FROM banka_hareketleri bh JOIN banka_hesaplari b ON b.id=bh.hesap_id WHERE bh.tarih >= ? GROUP BY bh.tur, b.para_birimi", [ayBasStr])
    .forEach(r => isGiris(r.tur) ? ekle(gelir, r.pb, r.t) : ekle(gider, r.pb, r.t));

  // Stok değeri yok (alış fiyatı tutulmuyor) — sadece adet bilgisi
  const dusukStok = getAll('SELECT ad, mevcut_miktar, min_miktar, birim FROM stoklar WHERE min_miktar > 0 AND mevcut_miktar <= min_miktar ORDER BY ad');

  const toplam = (k) => k.bakiye;
  const nakitIQD = kasalar.filter(k=>k.para_birimi==='IQD').reduce((s,k)=>s+toplam(k),0)
                 + bankalar.filter(b=>b.para_birimi==='IQD').reduce((s,b)=>s+toplam(b),0);
  const nakitUSD = kasalar.filter(k=>k.para_birimi==='USD').reduce((s,k)=>s+toplam(k),0)
                 + bankalar.filter(b=>b.para_birimi==='USD').reduce((s,b)=>s+toplam(b),0);

  return { kur, kasalar, bankalar, cari, gelir, gider, dusukStok,
           nakitIQD, nakitUSD,
           nakitToplamUSD: nakitUSD + nakitIQD / kur };
};
  H["hakedis:pozlar:getir"] = (_, proje_id) =>
  getAll('SELECT * FROM hakedis_pozlar WHERE proje_id = ? ORDER BY sira, id', [proje_id]);
  H["hakedis:poz:ekle"] = (_, d) => {
  const maxSira = getOne('SELECT COALESCE(MAX(sira),0) as m FROM hakedis_pozlar WHERE proje_id = ?', [d.proje_id]).m;
  const r = insertAndGet('hakedis_pozlar',
    'INSERT INTO hakedis_pozlar (proje_id, grup, poz_no, tanim, birim, kesif_miktar, bf_iscilik, bf_malzeme, sira) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [Number(d.proje_id), d.grup ?? '', d.poz_no ?? '', d.tanim, d.birim ?? 'Adet',
     Number(d.kesif_miktar) || 0, Number(d.bf_iscilik) || 0, Number(d.bf_malzeme) || 0, maxSira + 1]);
  saveDb();
  return r;
};
  H["hakedis:poz:guncelle"] = (_, id, d) => {
  run('UPDATE hakedis_pozlar SET grup=?, poz_no=?, tanim=?, birim=?, kesif_miktar=?, bf_iscilik=?, bf_malzeme=? WHERE id=?',
    [d.grup ?? '', d.poz_no ?? '', d.tanim, d.birim ?? 'Adet',
     Number(d.kesif_miktar) || 0, Number(d.bf_iscilik) || 0, Number(d.bf_malzeme) || 0, id]);
  saveDb();
  return true;
};
  H["hakedis:poz:sil"] = (_, id) => {
  run('DELETE FROM hakedis_pozlar WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["hakedis:poz:tumunu:sil"] = (_, proje_id) => {
  const n = getAll('SELECT id FROM hakedis_pozlar WHERE proje_id = ?', [proje_id]).length;
  run('DELETE FROM hakedis_pozlar WHERE proje_id = ?', [proje_id]);
  saveDb();
  return n;
};
  H["hakedis:boq:import"] = (_, { proje_id, satirlar, temizle }) => {
  if (!proje_id) throw new Error('Proje seçilmedi.');
  if (temizle) {
    run('DELETE FROM hakedis_pozlar WHERE proje_id = ?', [proje_id]);
  }
  let sira = getOne('SELECT COALESCE(MAX(sira),0) as m FROM hakedis_pozlar WHERE proje_id = ?', [proje_id]).m;
  let eklenen = 0;
  for (const s of (satirlar || [])) {
    if (!s.tanim || !String(s.tanim).trim()) continue;
    sira++;
    run('INSERT INTO hakedis_pozlar (proje_id, grup, poz_no, tanim, birim, kesif_miktar, bf_iscilik, bf_malzeme, sira) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [proje_id, s.grup || '', s.poz_no || '', String(s.tanim).trim(), s.birim || 'Adet',
       Number(s.kesif_miktar) || 0, Number(s.bf_iscilik) || 0, Number(s.bf_malzeme) || 0, sira]);
    eklenen++;
  }
  saveDb();
  return { ok: true, eklenen };
};
  H["hakedisler:getir"] = (_, proje_id) =>
  getAll('SELECT * FROM hakedisler WHERE proje_id = ? ORDER BY hakedis_no DESC', [proje_id]);
  H["hakedis:ekle"] = (_, d) => {
  const no = (getOne('SELECT COALESCE(MAX(hakedis_no),0) as m FROM hakedisler WHERE proje_id = ?', [d.proje_id]).m) + 1;
  const r = insertAndGet('hakedisler',
    'INSERT INTO hakedisler (proje_id, hakedis_no, tarih) VALUES (?, ?, ?)',
    [Number(d.proje_id), no, d.tarih ?? '']);
  saveDb();
  return r;
};
  H["hakedis:sil"] = (_, id) => {
  run('DELETE FROM hakedis_satirlar WHERE hakedis_id = ?', [id]);
  run('DELETE FROM ilave_isler WHERE hakedis_id = ?', [id]);
  run('DELETE FROM kesintiler WHERE hakedis_id = ?', [id]);
  run('DELETE FROM progress_report WHERE hakedis_id = ?', [id]);
  run('DELETE FROM hakedisler WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["yesil:getir"] = (_, hakedis_id) => {
  const h = getOne('SELECT * FROM hakedisler WHERE id = ?', [hakedis_id]);
  if (!h) return null;
  const pozlar = getAll('SELECT * FROM hakedis_pozlar WHERE proje_id = ? ORDER BY sira, id', [h.proje_id]);
  const buMap = {};
  getAll('SELECT * FROM hakedis_satirlar WHERE hakedis_id = ?', [hakedis_id]).forEach(s => { buMap[s.poz_id] = s.bu_miktar || 0; });
  const rows = pozlar.map(p => {
    const onceki = yesilOncekiToplam(h.proje_id, h.hakedis_no, p.id); // J
    const bu = buMap[p.id] || 0;                                       // K
    const toplam = onceki + bu;                                        // I = J + K
    const oran = toplam ? (bu / toplam) : 0;                           // L = K / I
    const esas = toplam * oran;                                        // M = I × L (= bu)
    return { poz: p, onceki, bu, toplam, oran, esas };
  });
  return { hakedis: h, rows };
};
  H["yesil:kaydet"] = (_, hakedis_id, satirlar) => {
  for (const s of (satirlar || [])) {
    const bu = Number(s.bu) || 0;
    const varMi = getOne('SELECT id FROM hakedis_satirlar WHERE hakedis_id = ? AND poz_id = ?', [hakedis_id, s.poz_id]);
    if (varMi) run('UPDATE hakedis_satirlar SET bu_miktar = ? WHERE id = ?', [bu, varMi.id]);
    else       run('INSERT INTO hakedis_satirlar (hakedis_id, poz_id, bu_miktar) VALUES (?, ?, ?)', [hakedis_id, s.poz_id, bu]);
  }
  saveDb();
  return true;
};
  H["icmal:getir"] = (_, hakedis_id, mod) => hesaplaIcmal(hakedis_id, mod);
  H["ilave:getir"] = (_, hakedis_id) => {
  const h = getOne('SELECT * FROM hakedisler WHERE id = ?', [hakedis_id]);
  if (!h) return null;
  const satirlar = getAll('SELECT * FROM ilave_isler WHERE hakedis_id = ? ORDER BY sira, id', [hakedis_id]);
  const rows = satirlar.map(s => {
    const parite = Number(s.parite) || 0;
    const tutar = (Number(s.miktar) || 0) * (Number(s.birim_fiyat) || 0) * (parite > 0 ? parite : 1);
    return { ...s, tutar };
  });
  const genelToplam = rows.reduce((a, r) => a + (r.tutar || 0), 0);
  return { hakedis: h, rows, genelToplam };
};
  H["ilave:kaydet"] = (_, hakedis_id, satirlar) => {
  run('DELETE FROM ilave_isler WHERE hakedis_id = ?', [hakedis_id]);
  (satirlar || []).forEach((s, i) => {
    run(`INSERT INTO ilave_isler (hakedis_id, tutanak_no, tutanak_tarih, imalat_adi, kirilim, birim, miktar, birim_fiyat, parite, sira)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [hakedis_id, s.tutanak_no ?? '', s.tutanak_tarih ?? '', s.imalat_adi ?? '', s.kirilim ?? '',
       s.birim ?? '', Number(s.miktar) || 0, Number(s.birim_fiyat) || 0, Number(s.parite) || 0, i + 1]);
  });
  saveDb();
  return true;
};
  H["kesinti:getir"] = (_, hakedis_id) => {
  const h = getOne('SELECT * FROM hakedisler WHERE id = ?', [hakedis_id]);
  if (!h) return null;
  const satirlar = getAll('SELECT * FROM kesintiler WHERE hakedis_id = ? ORDER BY sira, id', [hakedis_id]);
  const rows = satirlar.map(s => {
    const parite = Number(s.parite) || 0;
    const tutar = (Number(s.miktar) || 0) * (Number(s.birim_fiyat) || 0) * (parite > 0 ? parite : 1);
    return { ...s, tutar };
  });
  const genelToplam = rows.reduce((a, r) => a + (r.tutar || 0), 0);
  return { hakedis: h, rows, genelToplam };
};
  H["kesinti:kaydet"] = (_, hakedis_id, satirlar) => {
  run('DELETE FROM kesintiler WHERE hakedis_id = ?', [hakedis_id]);
  (satirlar || []).forEach((s, i) => {
    run(`INSERT INTO kesintiler (hakedis_id, tarih, aciklama, birim, miktar, birim_fiyat, parite, sira)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [hakedis_id, s.tarih ?? '', s.aciklama ?? '', s.birim ?? '',
       Number(s.miktar) || 0, Number(s.birim_fiyat) || 0, Number(s.parite) || 0, i + 1]);
  });
  saveDb();
  return true;
};
  H["arkakapak:getir"] = (_, hakedis_id) => {
  const h = getOne('SELECT * FROM hakedisler WHERE id = ?', [hakedis_id]);
  if (!h) return null;
  const proje = getOne('SELECT * FROM projeler WHERE id = ?', [h.proje_id]);
  const isc = hesaplaIcmal(hakedis_id, 'iscilik').toplamlar;   // işçilik tutarları
  const mlz = hesaplaIcmal(hakedis_id, 'malzeme').toplamlar;   // malzeme tutarları
  const ilaveTop    = tutarToplam('ilave_isler', h.proje_id, h.hakedis_no, false);
  const ilaveOnceki = tutarToplam('ilave_isler', h.proje_id, h.hakedis_no, true);
  const kesintiTop    = tutarToplam('kesintiler', h.proje_id, h.hakedis_no, false);
  const kesintiOnceki = tutarToplam('kesintiler', h.proje_id, h.hakedis_no, true);

  // her kalem {onceki, bu(=toplam-onceki), toplam}
  const k = (onceki, toplam) => ({ onceki, bu: toplam - onceki, toplam });
  const sifir = k(0, 0);
  const topla = (...xs) => ({
    onceki: xs.reduce((a, x) => a + x.onceki, 0),
    bu:     xs.reduce((a, x) => a + x.bu, 0),
    toplam: xs.reduce((a, x) => a + x.toplam, 0),
  });
  const cikar = (a, b) => ({ onceki: a.onceki - b.onceki, bu: a.bu - b.bu, toplam: a.toplam - b.toplam });

  // ── İŞÇİLİK ──
  const A = k(isc.oncekiTutar, isc.toplamTutar);   // gerçekleşen işçilik (Genel İcmal)
  const B = k(ilaveOnceki, ilaveTop);              // ilave işler
  const C = topla(A, B);                           // toplam işçilik = A+B
  const D = sifir;                                 // vergiler (KDV yok)
  const F = sifir;                                 // avans kesintileri
  const G = sifir;                                 // nakit teminat
  const H = k(kesintiOnceki, kesintiTop);          // diğer kesintiler (Kesintiler İcmali)
  const E = topla(F, G, H);                        // kesintiler toplamı = F+G+H
  const J = cikar(C, E);                           // net işçilik = C-E
  // ── MALZEME ──
  const Kf = sifir;                                // firma faturası
  const L1 = sifir;                                // tedarik edilen malzeme
  const L2 = k(mlz.oncekiTutar, mlz.toplamTutar);  // imalata giren malzeme (Genel İcmal)
  const Sa = sifir;                                // ihzarat
  const N  = sifir;                                // avans kesintileri (malzeme)
  const O  = sifir;                                // nakit teminat (malzeme)
  const M  = topla(N, O);                          // malzeme kesintileri = N+O
  const P  = cikar(L2, M);                         // net malzeme = L2-M
  const R  = topla(J, P);                          // işçilik + malzeme toplam = J+P

  // sözleşme tipi (otomatik): malzeme ve işçilik durumuna göre
  let tip = 'iscilik';
  if (isc.toplamTutar > 0 && mlz.toplamTutar > 0) tip = 'malzeme_iscilik';
  else if (mlz.toplamTutar > 0) tip = 'malzeme';

  return {
    hakedis: h, proje: proje ? proje.ad : '', tip,
    kalemler: { A, B, C, D, E, F, G, H, J, K: Kf, L1, L2, S: Sa, M, N, O, P, R }
  };
};
  H["arkakapak1:getir"] = (_, hakedis_id) => {
  const h = getOne('SELECT * FROM hakedisler WHERE id = ?', [hakedis_id]);
  if (!h) return null;
  const proje = getOne('SELECT * FROM projeler WHERE id = ?', [h.proje_id]);
  const iscT = hesaplaIcmal(hakedis_id, 'iscilik').toplamlar;
  const mlzT = hesaplaIcmal(hakedis_id, 'malzeme').toplamlar;
  const ilaveTop = tutarToplam('ilave_isler', h.proje_id, h.hakedis_no, false);
  const ilaveOnc = tutarToplam('ilave_isler', h.proje_id, h.hakedis_no, true);
  const kesTop = tutarToplam('kesintiler', h.proje_id, h.hakedis_no, false);
  const kesOnc = tutarToplam('kesintiler', h.proje_id, h.hakedis_no, true);

  const k = (o, t) => ({ onceki: o, bu: t - o, toplam: t });
  const z = k(0, 0);
  const topla = (...xs) => ({
    onceki: xs.reduce((a, x) => a + x.onceki, 0),
    bu:     xs.reduce((a, x) => a + x.bu, 0),
    toplam: xs.reduce((a, x) => a + x.toplam, 0),
  });
  const cikar = (a, b) => ({ onceki: a.onceki - b.onceki, bu: a.bu - b.bu, toplam: a.toplam - b.toplam });

  // ── 1. İSTİHKAK ──
  const A  = k(iscT.oncekiTutar, iscT.toplamTutar);  // 1.1 gerçekleşen işçilik (Genel İcmal)
  const B  = z;                                      // 1.2 tedarik edilen malzeme fatura (izlenmez)
  const C  = k(mlzT.oncekiTutar, mlzT.toplamTutar);  // 1.3 imalata giren malzeme (Genel İcmal)
  const D  = z;                                      // 1.4 imalata girmeyen (stok) malzeme = 0
  const E  = z;                                      // 1.5 ihzarat
  const F  = topla(A, C);                            // 1.6 F = A + C
  const G  = topla(E, F);                            // 1.7 G = E + F
  const H1 = z;                                      // 1.8.1 malzemeli ilave
  const H2 = k(ilaveOnc, ilaveTop);                  // 1.8.2 işçilik ilave (ADDITIONAL)
  const H  = topla(H1, H2);                          // 1.8 H = H1 + H2
  const I  = topla(G, H);                            // 1.9 I = G + H (faturaya esas)
  const J1 = z, J2 = z, J3 = z;                      // 1.10.x KDV/Stopaj/Damga (KDV yok)
  const J  = topla(J1, J2, J3);                      // 1.10 J = J1+J2+J3 (vergiler)
  const Kf = topla(I, J);                            // 1.11 K = I + J (fatura tutarı)
  // ── 2. KESİNTİLER ──
  const L1 = z, L2 = z, L3 = z, L4 = z, L5 = z;      // malzeme/yemek/personel/ceza...
  const L6 = k(kesOnc, kesTop);                      // 2.6 diğer = Kesintiler İcmali
  const L7 = z;                                      // %3 ırak vergisi
  const L  = topla(L1, L2, L3, L4, L5, L6, L7);      // 2. L = L1+..+L7
  // ── 3. AVANS ── (izlenmez)
  const M1 = z, N1 = z, M2 = z, N2 = z;
  const O  = z;                                      // 3.5 bakiye avans = M1-N1+M2-N2
  // ── 4. ALIKONULAN ── (izlenmez)
  const P1 = z, P2 = z;
  const P  = topla(P1, P2);                          // 4. P = P1 + P2
  // ── 5. NET ──
  const R1 = cikar(topla(A, H), L);                  // 5.1 net işçilik = (A+H) − kesinti
  const R2 = C;                                      // 5.2 net malzeme = imalata giren malzeme
  const R  = topla(R1, R2);                          // 5. R = R1 + R2

  return {
    hakedis: h, proje: proje ? proje.ad : '',
    kalemler: { A, B, C, D, E, F, G, H, H1, H2, I, J, J1, J2, J3, K: Kf,
                L, L1, L2, L3, L4, L5, L6, L7, M1, N1, M2, N2, O, P, P1, P2, R, R1, R2 }
  };
};
  H["progress:getir"] = (_, hakedis_id) => {
  const h = getOne('SELECT * FROM hakedisler WHERE id = ?', [hakedis_id]);
  if (!h) return null;
  const proje = getOne('SELECT * FROM projeler WHERE id = ?', [h.proje_id]);
  let data = getOne('SELECT * FROM progress_report WHERE hakedis_id = ?', [hakedis_id]);
  const isNew = !data;
  if (!data) {
    // varsayılanlar: önceki hakedişin künyesini taşı (varsa), yoksa proje/BOQ'tan üret
    const onceki = getOne(
      `SELECT pr.* FROM progress_report pr JOIN hakedisler hh ON hh.id = pr.hakedis_id
       WHERE hh.proje_id = ? AND hh.hakedis_no < ? ORDER BY hh.hakedis_no DESC LIMIT 1`,
      [h.proje_id, h.hakedis_no]);
    const kesifToplam = (hesaplaIcmal(hakedis_id, 'tum').toplamlar || {}).kesifTutar || 0;
    data = {};
    PROGRESS_ALANLAR.forEach(a => { data[a] = onceki ? onceki[a] : ''; });
    if (!onceki) {
      const fa = (getOne("SELECT deger FROM ayarlar WHERE anahtar = 'firma_adi'") || {}).deger || 'ALBRUS COMPANY';
      data.subcontractor = fa;
      data.subcontractor_full = fa;
      data.project_name = proje ? proje.ad : '';
      data.works_name = proje ? proje.ad : '';
      data.contract_value = kesifToplam;
    }
  }
  return { hakedis: h, proje: proje ? proje.ad : '', data, isNew };
};
  H["progress:kaydet"] = (_, hakedis_id, data) => {
  data = data || {};
  const cols = PROGRESS_ALANLAR;
  const vals = cols.map(a => a === 'contract_value' ? (Number(data[a]) || 0) : (data[a] ?? ''));
  const ph = cols.map(() => '?').join(', ');
  run('DELETE FROM progress_report WHERE hakedis_id = ?', [hakedis_id]);
  run(`INSERT INTO progress_report (hakedis_id, ${cols.join(', ')}) VALUES (?, ${ph})`, [hakedis_id, ...vals]);
  saveDb();
  return true;
};
  H["cek:getir"] = (_, f) => {
  const conds = [], params = [];
  if (f?.yon)   { conds.push('cs.yon = ?');   params.push(f.yon); }
  if (f?.durum) { conds.push('cs.durum = ?'); params.push(f.durum); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  return getAll(`
    SELECT cs.*, c.ad as cari_ad
    FROM cek_senet cs
    LEFT JOIN cariler c ON c.id = cs.cari_id
    ${where}
    ORDER BY cs.vade ASC, cs.id DESC
  `, params);
};
  H["cek:ekle"] = (_, d) => {
  const r = insertAndGet('cek_senet',
    `INSERT INTO cek_senet (tip, yon, cari_id, tutar, para_birimi, vade, tarih, banka, cek_no, durum, aciklama)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'portfoy', ?)`,
    [d.tip || 'cek', d.yon || 'alinan', d.cari_id ? Number(d.cari_id) : null,
     Number(d.tutar) || 0, d.para_birimi || 'USD', d.vade || '', d.tarih || '',
     d.banka || '', d.cek_no || '', d.aciklama || '']);
  saveDb();
  return r;
};
  H["cek:sil"] = (_, id) => {
  const cs = getOne('SELECT * FROM cek_senet WHERE id = ?', [id]);
  if (!cs) return false;
  // Tahsil/ödeme yapılmışsa önce hesap hareketini geri al
  if ((cs.durum === 'tahsil' || cs.durum === 'odendi') && cs.hesap_id) cekHareketGeriAl(cs);
  run('DELETE FROM cek_senet WHERE id = ?', [id]);
  saveDb();
  return true;
};
  H["cek:durum"] = (_, d) => {
  const cs = getOne('SELECT * FROM cek_senet WHERE id = ?', [d.id]);
  if (!cs) throw new Error('Kayıt bulunamadı.');
  const yeni = d.durum;
  const paraliEski = (cs.durum === 'tahsil' || cs.durum === 'odendi') && cs.hesap_id;
  const paraliYeni = (yeni === 'tahsil' || yeni === 'odendi');

  // Eski para hareketini geri al
  if (paraliEski) cekHareketGeriAl(cs);

  if (paraliYeni) {
    if (!d.hesap_id) throw new Error('Tahsil/ödeme için kasa veya banka seçin.');
    const belge = `CEK-${cs.id}`;
    const tarih = d.tarih || new Date().toISOString().split('T')[0];
    const giris = cs.yon === 'alinan'; // alınan çek tahsil → giriş, verilen çek ödendi → çıkış
    const ack = `${cs.tip === 'senet' ? 'Senet' : 'Çek'} ${giris ? 'tahsili' : 'ödemesi'} — ${cs.cek_no || ''}`.trim();
    if (d.hesap_tip === 'banka') {
      const hesap = getOne('SELECT * FROM banka_hesaplari WHERE id = ?', [Number(d.hesap_id)]);
      if (!hesap) throw new Error('Banka hesabı bulunamadı.');
      run('INSERT INTO banka_hareketleri (hesap_id, tarih, tur, tutar, aciklama, belge_no, cari_id) VALUES (?,?,?,?,?,?,?)',
        [hesap.id, tarih, giris ? 'giris' : 'cikis', cs.tutar, ack, belge, cs.cari_id]);
      run('UPDATE banka_hesaplari SET bakiye = ? WHERE id = ?', [hesap.bakiye + (giris ? cs.tutar : -cs.tutar), hesap.id]);
    } else {
      const kasa = getOne('SELECT * FROM kasalar WHERE id = ?', [Number(d.hesap_id)]);
      if (!kasa) throw new Error('Kasa bulunamadı.');
      run('INSERT INTO kasa_hareketleri (kasa_id, tarih, tur, tutar, aciklama, belge_no, cari_id) VALUES (?,?,?,?,?,?,?)',
        [kasa.id, tarih, giris ? 'tahsilat' : 'odeme', cs.tutar, ack, belge, cs.cari_id]);
      run('UPDATE kasalar SET bakiye = ? WHERE id = ?', [kasa.bakiye + (giris ? cs.tutar : -cs.tutar), kasa.id]);
    }
    run('UPDATE cek_senet SET durum = ?, hesap_tip = ?, hesap_id = ? WHERE id = ?',
      [yeni, d.hesap_tip || 'kasa', Number(d.hesap_id), cs.id]);
  } else {
    run('UPDATE cek_senet SET durum = ?, hesap_tip = ?, hesap_id = NULL WHERE id = ?', [yeni, '', cs.id]);
  }
  saveDb();
  return true;
};
  H["dashboard:uyarilar"] = () => {
  const dusukStok = getAll('SELECT ad, mevcut_miktar, min_miktar, birim FROM stoklar WHERE min_miktar > 0 AND mevcut_miktar <= min_miktar ORDER BY mevcut_miktar ASC');
  const borclular = getAll("SELECT ad, bakiye_IQD, bakiye_USD FROM cariler WHERE bakiye_IQD > 0 OR bakiye_USD > 0 ORDER BY (bakiye_USD + bakiye_IQD) DESC");
  const acikFaturalar = getAll(`
    SELECT id, fatura_no, tur, para_birimi, toplam, indirim, COALESCE(odenen,0) as odenen, cari_id
    FROM faturalar
    WHERE (belge_turu IS NULL OR belge_turu = 'fatura') AND cari_id IS NOT NULL
      AND (COALESCE(odenen,0) < (toplam - COALESCE(indirim,0)) - 0.001)
    ORDER BY tarih DESC`);
  const acikToplam = {};
  acikFaturalar.forEach(f => {
    const kalan = Math.max(0, f.toplam - (f.indirim || 0) - f.odenen);
    acikToplam[f.para_birimi] = (acikToplam[f.para_birimi] || 0) + kalan;
  });
  return {
    dusukStok, borclular,
    acikFaturaSayisi: acikFaturalar.length, acikToplam
  };
};
  H["dashboard:ozet"] = () => {
  const kasalar  = getAll('SELECT * FROM kasalar ORDER BY para_birimi, ad');
  const bankalar = getAll('SELECT * FROM banka_hesaplari ORDER BY para_birimi, banka_adi');

  const ayBas = new Date();
  ayBas.setDate(1);
  const ayBasStr = ayBas.toISOString().split('T')[0];

  const ayHar = getAll(
    "SELECT tur, k.para_birimi, SUM(kh.tutar) as toplam FROM kasa_hareketleri kh JOIN kasalar k ON k.id = kh.kasa_id WHERE kh.tarih >= ? GROUP BY kh.tur, k.para_birimi",
    [ayBasStr]
  );
  const gelirMap = {}, giderMap = {};
  ayHar.forEach(r => {
    if (isGiris(r.tur)) gelirMap[r.para_birimi] = (gelirMap[r.para_birimi] || 0) + r.toplam;
    else                giderMap[r.para_birimi] = (giderMap[r.para_birimi] || 0) + r.toplam;
  });

  const ayHarBanka = getAll(
    "SELECT bh.tur, b.para_birimi, SUM(bh.tutar) as toplam FROM banka_hareketleri bh JOIN banka_hesaplari b ON b.id = bh.hesap_id WHERE bh.tarih >= ? GROUP BY bh.tur, b.para_birimi",
    [ayBasStr]
  );
  ayHarBanka.forEach(r => {
    if (isGiris(r.tur)) gelirMap[r.para_birimi] = (gelirMap[r.para_birimi] || 0) + r.toplam;
    else                giderMap[r.para_birimi] = (giderMap[r.para_birimi] || 0) + r.toplam;
  });

  const sonHareketler = getAll(`
    SELECT kh.id, kh.tarih, kh.tur, kh.tutar, kh.aciklama, k.para_birimi, k.ad as kasa_ad,
           c.ad as cari_ad, p.ad as proje_ad
    FROM kasa_hareketleri kh
    JOIN kasalar k ON k.id = kh.kasa_id
    LEFT JOIN cariler c ON c.id = kh.cari_id
    LEFT JOIN projeler p ON p.id = kh.proje_id
    ORDER BY kh.tarih DESC, kh.id DESC
    LIMIT 15
  `);

  return {
    kasalar,
    bankalar,
    aylikGelir: Object.entries(gelirMap).map(([para_birimi, toplam]) => ({ para_birimi, toplam })),
    aylikGider: Object.entries(giderMap).map(([para_birimi, toplam]) => ({ para_birimi, toplam })),
    sonHareketler
  };
};
  return H;
};
module.exports.SEMA = "\r\n    CREATE TABLE IF NOT EXISTS kasalar (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      ad TEXT NOT NULL,\r\n      para_birimi TEXT NOT NULL DEFAULT 'IQD',\r\n      bakiye REAL NOT NULL DEFAULT 0\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS kasa_hareketleri (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      kasa_id INTEGER NOT NULL,\r\n      tarih TEXT NOT NULL,\r\n      tur TEXT NOT NULL,\r\n      tutar REAL NOT NULL,\r\n      aciklama TEXT DEFAULT '',\r\n      belge_no TEXT DEFAULT '',\r\n      cari_id INTEGER,\r\n      proje_id INTEGER\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS banka_hesaplari (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      banka_adi TEXT NOT NULL,\r\n      hesap_no TEXT DEFAULT '',\r\n      para_birimi TEXT NOT NULL DEFAULT 'IQD',\r\n      bakiye REAL NOT NULL DEFAULT 0\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS banka_hareketleri (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      hesap_id INTEGER NOT NULL,\r\n      tarih TEXT NOT NULL,\r\n      tur TEXT NOT NULL,\r\n      tutar REAL NOT NULL,\r\n      aciklama TEXT DEFAULT '',\r\n      belge_no TEXT DEFAULT '',\r\n      cari_id INTEGER,\r\n      proje_id INTEGER\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS cariler (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      ad TEXT NOT NULL,\r\n      tur TEXT NOT NULL,\r\n      telefon TEXT DEFAULT '',\r\n      adres TEXT DEFAULT '',\r\n      bakiye_IQD REAL DEFAULT 0,\r\n      bakiye_USD REAL DEFAULT 0\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS cari_hareketleri (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      cari_id INTEGER NOT NULL,\r\n      tarih TEXT NOT NULL,\r\n      tur TEXT NOT NULL,\r\n      tutar REAL NOT NULL,\r\n      para_birimi TEXT NOT NULL DEFAULT 'IQD',\r\n      aciklama TEXT DEFAULT '',\r\n      belge_no TEXT DEFAULT '',\r\n      kaynak TEXT DEFAULT ''\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS projeler (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      ad TEXT NOT NULL,\r\n      aciklama TEXT DEFAULT '',\r\n      durum TEXT DEFAULT 'aktif',\r\n      baslangic TEXT DEFAULT '',\r\n      bitis TEXT DEFAULT ''\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS kategoriler (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      ad TEXT NOT NULL,\r\n      tur TEXT NOT NULL\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS faturalar (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      fatura_no TEXT NOT NULL,\r\n      tur TEXT NOT NULL,\r\n      tarih TEXT NOT NULL,\r\n      cari_id INTEGER,\r\n      para_birimi TEXT NOT NULL DEFAULT 'IQD',\r\n      toplam REAL NOT NULL DEFAULT 0,\r\n      aciklama TEXT DEFAULT '',\r\n      durum TEXT DEFAULT 'acik'\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS fatura_kalemleri (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      fatura_id INTEGER NOT NULL,\r\n      aciklama TEXT NOT NULL,\r\n      miktar REAL NOT NULL DEFAULT 1,\r\n      birim_fiyat REAL NOT NULL DEFAULT 0,\r\n      toplam REAL NOT NULL DEFAULT 0\r\n    );\r\n  \n\r\n    CREATE TABLE IF NOT EXISTS stoklar (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      kod TEXT DEFAULT '',\r\n      ad TEXT NOT NULL,\r\n      birim TEXT DEFAULT 'Pcs',\r\n      kategori TEXT DEFAULT '',\r\n      mevcut_miktar REAL DEFAULT 0,\r\n      min_miktar REAL DEFAULT 0,\r\n      aciklama TEXT DEFAULT ''\r\n    );\r\n    CREATE TABLE IF NOT EXISTS stok_hareketleri (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      stok_id INTEGER NOT NULL,\r\n      tarih TEXT NOT NULL,\r\n      tur TEXT NOT NULL,\r\n      miktar REAL NOT NULL,\r\n      onceki_miktar REAL NOT NULL DEFAULT 0,\r\n      sonraki_miktar REAL NOT NULL DEFAULT 0,\r\n      fatura_id INTEGER,\r\n      aciklama TEXT DEFAULT ''\r\n    );\r\n  \n\r\n    CREATE TABLE IF NOT EXISTS ortaklar (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      ad TEXT NOT NULL,\r\n      soyad TEXT DEFAULT '',\r\n      telefon TEXT DEFAULT '',\r\n      email TEXT DEFAULT '',\r\n      hisse_orani REAL DEFAULT 0,\r\n      giris_tarihi TEXT DEFAULT '',\r\n      notlar TEXT DEFAULT '',\r\n      durum TEXT DEFAULT 'aktif'\r\n    );\r\n    CREATE TABLE IF NOT EXISTS ortak_hareketleri (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      ortak_id INTEGER NOT NULL,\r\n      tarih TEXT NOT NULL,\r\n      tur TEXT NOT NULL,\r\n      tutar REAL NOT NULL,\r\n      para_birimi TEXT DEFAULT 'USD',\r\n      odeme_turu TEXT DEFAULT 'kasa',\r\n      kaynak_id INTEGER,\r\n      aciklama TEXT DEFAULT '',\r\n      belge_no TEXT DEFAULT ''\r\n    );\r\n  \n\r\n    CREATE TABLE IF NOT EXISTS puantaj (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      personel_id INTEGER NOT NULL,\r\n      yil INTEGER NOT NULL,\r\n      ay INTEGER NOT NULL,\r\n      gun INTEGER NOT NULL,\r\n      durum TEXT DEFAULT '',\r\n      UNIQUE(personel_id, yil, ay, gun)\r\n    );\r\n  \n\r\n    CREATE TABLE IF NOT EXISTS personeller (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      ad TEXT NOT NULL,\r\n      soyad TEXT DEFAULT '',\r\n      pozisyon TEXT DEFAULT '',\r\n      telefon TEXT DEFAULT '',\r\n      ise_giris TEXT DEFAULT '',\r\n      maas REAL DEFAULT 0,\r\n      para_birimi TEXT DEFAULT 'USD',\r\n      durum TEXT DEFAULT 'aktif'\r\n    );\r\n    CREATE TABLE IF NOT EXISTS maas_odemeleri (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      personel_id INTEGER NOT NULL,\r\n      donem TEXT NOT NULL,\r\n      tarih TEXT NOT NULL,\r\n      brut REAL NOT NULL DEFAULT 0,\r\n      kesinti REAL DEFAULT 0,\r\n      net REAL NOT NULL DEFAULT 0,\r\n      para_birimi TEXT DEFAULT 'USD',\r\n      odeme_turu TEXT DEFAULT 'kasa',\r\n      kaynak_id INTEGER,\r\n      aciklama TEXT DEFAULT ''\r\n    );\r\n    CREATE TABLE IF NOT EXISTS personel_hareketleri (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      personel_id INTEGER NOT NULL,\r\n      tarih TEXT NOT NULL,\r\n      tur TEXT NOT NULL,\r\n      tutar REAL NOT NULL DEFAULT 0,\r\n      kaynak TEXT DEFAULT '',\r\n      yil INTEGER DEFAULT NULL,\r\n      ay INTEGER DEFAULT NULL,\r\n      gun INTEGER DEFAULT NULL,\r\n      aciklama TEXT DEFAULT ''\r\n    );\r\n  \n\r\n    CREATE TABLE IF NOT EXISTS ayarlar (\r\n      anahtar TEXT PRIMARY KEY,\r\n      deger TEXT\r\n    );\r\n  \n\r\n    CREATE TABLE IF NOT EXISTS stok_gruplan (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      ad TEXT NOT NULL,\r\n      kod TEXT DEFAULT '',\r\n      aciklama TEXT DEFAULT ''\r\n    );\r\n  \n\r\n    CREATE TABLE IF NOT EXISTS hakedis_pozlar (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      proje_id INTEGER NOT NULL,\r\n      grup TEXT DEFAULT '',\r\n      poz_no TEXT DEFAULT '',\r\n      tanim TEXT NOT NULL,\r\n      birim TEXT DEFAULT 'Adet',\r\n      kesif_miktar REAL DEFAULT 0,\r\n      bf_iscilik REAL DEFAULT 0,\r\n      bf_malzeme REAL DEFAULT 0,\r\n      sira INTEGER DEFAULT 0\r\n    );\r\n    CREATE TABLE IF NOT EXISTS hakedisler (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      proje_id INTEGER NOT NULL,\r\n      hakedis_no INTEGER NOT NULL DEFAULT 1,\r\n      tarih TEXT DEFAULT ''\r\n    );\r\n    CREATE TABLE IF NOT EXISTS hakedis_satirlar (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      hakedis_id INTEGER NOT NULL,\r\n      poz_id INTEGER NOT NULL,\r\n      bu_miktar REAL DEFAULT 0,\r\n      UNIQUE(hakedis_id, poz_id)\r\n    );\r\n    CREATE TABLE IF NOT EXISTS ilave_isler (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      hakedis_id INTEGER NOT NULL,\r\n      tutanak_no TEXT DEFAULT '',\r\n      tutanak_tarih TEXT DEFAULT '',\r\n      imalat_adi TEXT DEFAULT '',\r\n      kirilim TEXT DEFAULT '',\r\n      birim TEXT DEFAULT '',\r\n      miktar REAL DEFAULT 0,\r\n      birim_fiyat REAL DEFAULT 0,\r\n      parite REAL DEFAULT 0,\r\n      sira INTEGER DEFAULT 0\r\n    );\r\n    CREATE TABLE IF NOT EXISTS kesintiler (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      hakedis_id INTEGER NOT NULL,\r\n      tarih TEXT DEFAULT '',\r\n      aciklama TEXT DEFAULT '',\r\n      birim TEXT DEFAULT '',\r\n      miktar REAL DEFAULT 0,\r\n      birim_fiyat REAL DEFAULT 0,\r\n      parite REAL DEFAULT 0,\r\n      sira INTEGER DEFAULT 0\r\n    );\r\n    CREATE TABLE IF NOT EXISTS progress_report (\r\n      hakedis_id INTEGER PRIMARY KEY,\r\n      subcontractor TEXT DEFAULT '',\r\n      works_name TEXT DEFAULT '',\r\n      type_manuf TEXT DEFAULT '',\r\n      nusha TEXT DEFAULT '',\r\n      ppc_type TEXT DEFAULT '',\r\n      project_name TEXT DEFAULT '',\r\n      project_location TEXT DEFAULT '',\r\n      scope TEXT DEFAULT '',\r\n      employer TEXT DEFAULT '',\r\n      contract_no TEXT DEFAULT '',\r\n      subcontractor_full TEXT DEFAULT '',\r\n      contract_value REAL DEFAULT 0,\r\n      change_order TEXT DEFAULT '',\r\n      guarantee TEXT DEFAULT '',\r\n      site_delivery_date TEXT DEFAULT '',\r\n      time_completion TEXT DEFAULT '',\r\n      additional_days TEXT DEFAULT '',\r\n      notes TEXT DEFAULT ''\r\n    );\r\n  \n\r\n    CREATE TABLE IF NOT EXISTS cek_senet (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      tip TEXT NOT NULL DEFAULT 'cek',\r\n      yon TEXT NOT NULL DEFAULT 'alinan',\r\n      cari_id INTEGER,\r\n      tutar REAL NOT NULL DEFAULT 0,\r\n      para_birimi TEXT NOT NULL DEFAULT 'USD',\r\n      vade TEXT DEFAULT '',\r\n      tarih TEXT DEFAULT '',\r\n      banka TEXT DEFAULT '',\r\n      cek_no TEXT DEFAULT '',\r\n      durum TEXT DEFAULT 'portfoy',\r\n      hesap_tip TEXT DEFAULT '',\r\n      hesap_id INTEGER,\r\n      aciklama TEXT DEFAULT ''\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS proje_kesif (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      proje_id INTEGER NOT NULL,\r\n      tur TEXT NOT NULL DEFAULT 'elektrik',\r\n      poz_no TEXT DEFAULT '',\r\n      ad TEXT NOT NULL DEFAULT '',\r\n      birim TEXT DEFAULT 'Adet',\r\n      miktar REAL DEFAULT 0,\r\n      birim_fiyat REAL DEFAULT 0,\r\n      para_birimi TEXT DEFAULT 'USD',\r\n      sira INTEGER DEFAULT 0\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS proje_iscilik_kesif (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      proje_id INTEGER NOT NULL,\r\n      isci_adi TEXT NOT NULL DEFAULT '',\r\n      gun REAL DEFAULT 0,\r\n      gundelik REAL DEFAULT 0,\r\n      para_birimi TEXT DEFAULT 'USD',\r\n      sira INTEGER DEFAULT 0\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS proje_kesif_3d (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      kesif_id INTEGER NOT NULL,\r\n      x REAL DEFAULT 0,\r\n      y REAL DEFAULT 0,\r\n      z REAL DEFAULT 0,\r\n      rotasyon_x REAL DEFAULT 0,\r\n      rotasyon_y REAL DEFAULT 0,\r\n      rotasyon_z REAL DEFAULT 0,\r\n      olcek REAL DEFAULT 1\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS proje_kat_plani (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      proje_id INTEGER NOT NULL,\r\n      resim_data TEXT,\r\n      items_json TEXT DEFAULT '[]',\r\n      tur TEXT DEFAULT 'elektrik',\r\n      olusturma_tarihi TEXT DEFAULT CURRENT_TIMESTAMP,\r\n      guncelleme_tarihi TEXT DEFAULT CURRENT_TIMESTAMP\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS proje_depo_3d (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      proje_id INTEGER NOT NULL,\r\n      nesneler_json TEXT DEFAULT '[]',\r\n      katmanlar_json TEXT DEFAULT '[]',\r\n      tur TEXT DEFAULT 'elektrik',\r\n      olusturma_tarihi TEXT DEFAULT CURRENT_TIMESTAMP,\r\n      guncelleme_tarihi TEXT DEFAULT CURRENT_TIMESTAMP\r\n    );\r\n\r\n    CREATE TABLE IF NOT EXISTS proje_3d_editor (\r\n      id INTEGER PRIMARY KEY AUTOINCREMENT,\r\n      proje_id INTEGER NOT NULL,\r\n      nesneler_json TEXT DEFAULT '[]',\r\n      tur TEXT DEFAULT 'elektrik',\r\n      olusturma_tarihi TEXT DEFAULT CURRENT_TIMESTAMP,\r\n      guncelleme_tarihi TEXT DEFAULT CURRENT_TIMESTAMP\r\n    );\r\n  \n";
module.exports.MIGRATIONS = ["ALTER TABLE cariler ADD COLUMN vergi_no TEXT DEFAULT ''","ALTER TABLE fatura_kalemleri ADD COLUMN birim TEXT DEFAULT 'Adet'","ALTER TABLE fatura_kalemleri ADD COLUMN marka TEXT DEFAULT ''","ALTER TABLE faturalar ADD COLUMN indirim INTEGER DEFAULT 0","ALTER TABLE fatura_kalemleri ADD COLUMN stok_id INTEGER","ALTER TABLE kasa_hareketleri ADD COLUMN ortak_id INTEGER","ALTER TABLE banka_hareketleri ADD COLUMN ortak_id INTEGER","ALTER TABLE personel_hareketleri ADD COLUMN yil INTEGER DEFAULT NULL","ALTER TABLE personel_hareketleri ADD COLUMN ay INTEGER DEFAULT NULL","ALTER TABLE personel_hareketleri ADD COLUMN gun INTEGER DEFAULT NULL","ALTER TABLE puantaj ADD COLUMN mesai_saat REAL DEFAULT 0","ALTER TABLE faturalar ADD COLUMN belge_turu TEXT DEFAULT 'fatura'","ALTER TABLE maas_odemeleri ADD COLUMN prim REAL DEFAULT 0","ALTER TABLE maas_odemeleri ADD COLUMN kesinti_neden TEXT DEFAULT ''","ALTER TABLE stoklar ADD COLUMN barkod TEXT DEFAULT ''","ALTER TABLE stoklar ADD COLUMN alis_fiyat REAL DEFAULT 0","ALTER TABLE cariler ADD COLUMN fatura_no_prefix TEXT DEFAULT ''","ALTER TABLE stoklar ADD COLUMN satis_fiyat REAL DEFAULT 0","ALTER TABLE stoklar ADD COLUMN para_birimi TEXT DEFAULT 'USD'","ALTER TABLE faturalar ADD COLUMN odenen REAL DEFAULT 0","ALTER TABLE faturalar ADD COLUMN vade TEXT DEFAULT ''","ALTER TABLE kasa_hareketleri ADD COLUMN kategori_id INTEGER","ALTER TABLE banka_hareketleri ADD COLUMN kategori_id INTEGER","ALTER TABLE banka_hareketleri ADD COLUMN kaynak TEXT DEFAULT ''","ALTER TABLE personeller ADD COLUMN proje_id INTEGER","ALTER TABLE maas_odemeleri ADD COLUMN donem_bas TEXT DEFAULT ''","ALTER TABLE maas_odemeleri ADD COLUMN donem_bit TEXT DEFAULT ''","ALTER TABLE stoklar ADD COLUMN grup_id INTEGER","ALTER TABLE stok_gruplan ADD COLUMN parent_id INTEGER"];
