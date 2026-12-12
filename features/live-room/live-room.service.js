/* ==============================================================================
 * Mellow Chords — Real-time Live Room Service
 * Zero-Build Vanilla ES6+ Classic Browser Script (IIFE)
 * Supports Supabase Realtime (Presence + Broadcast + Postgres Changes)
 * and Local BroadcastChannel Cross-Tab Sync Fallback
 * Exposes: window.MellowLiveRoomService
 * ============================================================================== */
(function (root) {
  'use strict';

  var LOCAL_ROOMS_KEY = 'mellowchords.liverooms.local.v1';

  function genRoomCode() {
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var out = '';
    for (var i = 0; i < 6; i++) {
      out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
  }

  function genId(prefix) {
    return (prefix || 'rm') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function loadLocalRooms() {
    try {
      var raw = localStorage.getItem(LOCAL_ROOMS_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveLocalRooms(rooms) {
    try {
      localStorage.setItem(LOCAL_ROOMS_KEY, JSON.stringify(rooms.slice(0, 30)));
    } catch (_) {}
  }

  function resolveSnapshotImages(song) {
    var out = [];
    var seen = new Set();
    function pushUrl(raw) {
      if (typeof raw !== 'string') return;
      var u = raw.trim();
      if (!u) return;
      var ctMatch = u.match(/^ct-img-(\d+)$/i);
      if (ctMatch) {
        u = 'https://chordtabs.in.th/img/nm/' + ctMatch[1] + '.png';
      }
      if (!seen.has(u)) {
        seen.add(u);
        out.push(u);
      }
    }
    if (Array.isArray(song.images)) {
      song.images.forEach(pushUrl);
    }
    if (!out.length && Array.isArray(song.imgUrls)) {
      song.imgUrls.forEach(pushUrl);
    }
    if (!out.length && song.imageUrl) {
      pushUrl(song.imageUrl);
    }
    if (!out.length && song._ctSongId) {
      pushUrl('https://chordtabs.in.th/img/nm/' + String(song._ctSongId) + '.png');
    }
    if (!out.length) {
      var srcJoined = [song.src, song.url, song.sourceUrl].filter(Boolean).join(' ');
      var ctUrlMatch = srcJoined.match(/chordtabs\.in\.th\/(\d+)/i) || srcJoined.match(/[?&]song_id=(\d+)/i);
      if (ctUrlMatch) {
        pushUrl('https://chordtabs.in.th/img/nm/' + ctUrlMatch[1] + '.png');
      }
    }
    return out.slice(0, 12);
  }

  function clampDbShift(n) {
    var x = Math.trunc(Number(n) || 0);
    if (x > 12) return 12;
    if (x < -12) return -12;
    return x;
  }

  function clampPgColumnShift(n) {
    var x = clampDbShift(n);
    if (x > 11) return 11;
    if (x < -11) return -11;
    return x;
  }

  function normalizeAccidentalMode(mode) {
    return (mode === 'sharp' || mode === 'flat' || mode === 'auto') ? mode : 'auto';
  }

  function sanitizeRoomTabs(tabs) {
    if (!Array.isArray(tabs)) return [];
    var out = [];
    var seenTabIds = new Set();
    for (var i = 0; i < tabs.length && out.length < 16; i++) {
      var t = tabs[i];
      if (!t || !t.songId) continue;
      var tid = String(t.tabId || genId('rtab'));
      if (seenTabIds.has(tid)) tid = genId('rtab');
      seenTabIds.add(tid);
      out.push({
        tabId: tid,
        songId: String(t.songId),
        title: String(t.title || 'ไม่ระบุชื่อเพลง'),
        artist: String(t.artist || ''),
        key: String(t.key || ''),
        shift: clampDbShift(t.shift || 0)
      });
    }
    return out;
  }

  function extractSnapshotRoomMeta(snapshot) {
    var first = (Array.isArray(snapshot) && snapshot.length && snapshot[0]) ? snapshot[0] : null;
    if (!first) return {};
    var meta = {};
    if (first._room_display_mode === 'text' || first._room_display_mode === 'image') {
      meta.display_mode = first._room_display_mode;
    }
    if (first._room_accidental_mode === 'auto' || first._room_accidental_mode === 'sharp' || first._room_accidental_mode === 'flat') {
      meta.accidental_mode = first._room_accidental_mode;
    }
    if (Array.isArray(first._room_tabs)) {
      meta.room_tabs = sanitizeRoomTabs(first._room_tabs);
    }
    if (typeof first._room_active_tab_id === 'string' && first._room_active_tab_id) {
      meta.active_tab_id = first._room_active_tab_id;
    }
    if (typeof first._room_key_shift === 'number' && !isNaN(first._room_key_shift)) {
      meta.key_shift = clampDbShift(first._room_key_shift);
    }
    return meta;
  }

  function applySnapshotMetaToRoom(room) {
    if (!room) return room;
    var meta = extractSnapshotRoomMeta(room.setlist_snapshot);
    if (!room.display_mode && meta.display_mode) room.display_mode = meta.display_mode;
    if (!room.accidental_mode && meta.accidental_mode) room.accidental_mode = meta.accidental_mode;
    if (!Array.isArray(room.room_tabs) && Array.isArray(meta.room_tabs)) room.room_tabs = meta.room_tabs;
    if (!room.active_tab_id && meta.active_tab_id) room.active_tab_id = meta.active_tab_id;
    if (typeof meta.key_shift === 'number' && Math.abs(meta.key_shift) === 12 && Math.abs(Number(room.current_key_shift) || 0) === 11) {
      room.current_key_shift = meta.key_shift;
    }
    return room;
  }

  function stampRoomMetaOnSnapshot(snapshot, metaObj) {
    if (!Array.isArray(snapshot) || !snapshot.length || !snapshot[0] || !metaObj) return;
    var first = snapshot[0];
    if (metaObj.display_mode === 'text' || metaObj.display_mode === 'image') {
      first._room_display_mode = metaObj.display_mode;
    }
    if (metaObj.accidental_mode) {
      first._room_accidental_mode = normalizeAccidentalMode(metaObj.accidental_mode);
    }
    if (Array.isArray(metaObj.room_tabs)) {
      first._room_tabs = sanitizeRoomTabs(metaObj.room_tabs);
    }
    if (metaObj.active_tab_id !== undefined) {
      first._room_active_tab_id = metaObj.active_tab_id || null;
    }
    if (typeof metaObj.current_key_shift === 'number' && !isNaN(metaObj.current_key_shift)) {
      first._room_key_shift = clampDbShift(metaObj.current_key_shift);
    }
  }

  function sanitizeSongSnapshot(songs, roomMetaOrMode) {
    if (!Array.isArray(songs)) return [];
    var out = songs
      .filter(function (s) { return s && s.type !== 'break'; })
      .map(function (s) {
        var cached = (!s.chordpro_content && !s.parsedChordSheet && root.MellowChordParser && typeof root.MellowChordParser.getCachedParsedChord === 'function')
          ? root.MellowChordParser.getCachedParsedChord(s)
          : s.parsedChordSheet;
        var cpContent = s.chordpro_content || (cached && (cached.chordpro_content || cached.chordPro)) || '';
        var origKey = s.original_key || (cached && (cached.original_key || cached.originalKey)) || s.key || '';
        return {
          id: s.id || genId('song'),
          title: s.title || 'ไม่ระบุชื่อเพลง',
          artist: s.artist || '',
          key: origKey,
          original_key: origKey,
          chordpro_content: cpContent,
          source_domain: s.source_domain || (cached && cached.source_domain) || '',
          is_verified: Boolean(s.is_verified || (cached && cached.is_verified)),
          targetKey: s.targetKey || '',
          shift: typeof s.shift === 'number' && !isNaN(s.shift) ? clampDbShift(s.shift) : 0,
          text: s.text || '',
          src: s.src || s.url || s.sourceUrl || '',
          images: resolveSnapshotImages(s),
          _ctSongId: s._ctSongId || null,
          parsedChordSheet: cached || s.parsedChordSheet || null
        };
      });
    if (out.length && roomMetaOrMode) {
      if (typeof roomMetaOrMode === 'string') {
        stampRoomMetaOnSnapshot(out, { display_mode: roomMetaOrMode });
      } else if (typeof roomMetaOrMode === 'object') {
        stampRoomMetaOnSnapshot(out, roomMetaOrMode);
      }
    }
    return out;
  }

  function createService(deps) {
    var getSupabase = deps && typeof deps.getSupabase === 'function' ? deps.getSupabase : function () { return null; };
    var getCurrentUser = deps && typeof deps.getCurrentUser === 'function' ? deps.getCurrentUser : function () { return null; };
    var isCloudActive = deps && typeof deps.isCloudActive === 'function' ? deps.isCloudActive : function () { return false; };

    var activeChannel = null;
    var activeBroadcast = null;
    var activeRoomId = null;
    var activeReconnectTriggerFn = null;
    var clientTabId = genId('tab');
    var localPresenceMap = new Map();

    function getMe() {
      var u = getCurrentUser();
      if (u && u.id) return u;
      return { id: 'local-me', username: 'นักดนตรี (Local)', email: 'local@mellowchords.local', isCloud: false };
    }

    function useCloud() {
      var sb = getSupabase();
      var u = getCurrentUser();
      return !!(sb && u && u.id && isCloudActive());
    }

    function isMissingTableError(err) {
      if (!err) return false;
      var msg = String(err.message || err.details || err.hint || '');
      return err.code === '42P01' || err.code === 'PGRST205' || /does not exist|Could not find the table/i.test(msg);
    }

    /* ---------------- 1) Create Live Room ---------------- */
    async function createRoom(params) {
      var me = getMe();
      var name = String((params && params.name) || '').trim() || 'Live Session';
      var setlistId = params && params.setlistId ? String(params.setlistId) : null;
      var bandGroupId = params && params.bandGroupId ? String(params.bandGroupId) : null;
      var displayMode = (params && params.displayMode === 'text') ? 'text' : 'image';
      var snapshot = sanitizeSongSnapshot(params && params.songs, displayMode);
      if (!snapshot.length) {
        throw new Error('กรุณาเลือกเซ็ตลิสต์ที่มีอย่างน้อย 1 เพลง');
      }
      var invitedUserIds = Array.isArray(params && params.invitedUserIds)
        ? Array.from(new Set(params.invitedUserIds.filter(function (id) { return id && id !== me.id; })))
        : [];
      var roomCode = genRoomCode();
      var firstSong = snapshot[0];
      var initShift = clampDbShift(typeof firstSong.shift === 'number' ? firstSong.shift : 0);
      var initTabId = genId('rtab');
      var initTabs = [{
        tabId: initTabId,
        songId: firstSong.id,
        title: firstSong.title,
        artist: firstSong.artist || '',
        key: firstSong.original_key || firstSong.key || '',
        shift: initShift
      }];
      stampRoomMetaOnSnapshot(snapshot, {
        display_mode: displayMode,
        accidental_mode: 'auto',
        room_tabs: initTabs,
        active_tab_id: initTabId,
        current_key_shift: initShift
      });

      if (useCloud()) {
        var sb = getSupabase();
        try {
          var res = await sb
            .from('live_rooms')
            .insert({
              room_code: roomCode,
              name: name,
              host_id: me.id,
              band_group_id: bandGroupId,
              setlist_id: setlistId,
              setlist_snapshot: snapshot,
              current_song_index: 0,
              current_song_id: firstSong.id,
              current_key_shift: clampPgColumnShift(initShift),
              is_active: true
            })
            .select()
            .single();

          if (res.error) throw res.error;
          var created = res.data;
          created.display_mode = displayMode;
          created.accidental_mode = 'auto';
          created.room_tabs = initTabs;
          created.active_tab_id = initTabId;
          created.current_key_shift = initShift;
          try { localStorage.setItem('mellowchords.liveroom.mode.' + created.id, displayMode); } catch (_) {}

          if (invitedUserIds.length) {
            var memberRows = invitedUserIds.map(function (uid) {
              return { room_id: created.id, user_id: uid, role: 'member', status: 'invited' };
            });
            await sb.from('live_room_members').upsert(memberRows, { onConflict: 'room_id,user_id' });
          }

          return { mode: 'cloud', room: created };
        } catch (err) {
          if (!isMissingTableError(err)) throw err;
        }
      }

      var rooms = loadLocalRooms();
      var localRoom = {
        id: genId('room'),
        room_code: roomCode,
        name: name,
        host_id: me.id,
        host_name: me.username || 'Host',
        band_group_id: bandGroupId,
        display_mode: displayMode,
        accidental_mode: 'auto',
        room_tabs: initTabs,
        active_tab_id: initTabId,
        setlist_id: setlistId,
        setlist_snapshot: snapshot,
        current_song_index: 0,
        current_song_id: firstSong.id,
        current_key_shift: initShift,
        is_active: true,
        invited_user_ids: invitedUserIds,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      rooms.unshift(localRoom);
      saveLocalRooms(rooms);
      return { mode: 'local', room: localRoom };
    }

    /* ---------------- 2) List Active Rooms / Invitations ---------------- */
    async function listMyRooms() {
      var me = getMe();

      if (useCloud()) {
        var sb = getSupabase();
        try {
          var mRes = await sb
            .from('live_room_members')
            .select('room_id, role, status')
            .eq('user_id', me.id);
          if (mRes.error) throw mRes.error;
          var memberRoomIds = (mRes.data || []).map(function (r) { return r.room_id; });

          var q = sb
            .from('live_rooms')
            .select('*')
            .eq('is_active', true)
            .order('updated_at', { ascending: false })
            .limit(20);

          if (memberRoomIds.length) {
            q = q.or('host_id.eq.' + me.id + ',id.in.(' + memberRoomIds.join(',') + ')');
          } else {
            q = q.eq('host_id', me.id);
          }

          var rRes = await q;
          if (rRes.error) throw rRes.error;
          var cloudRooms = (rRes.data || []).map(function (rm) {
            return applySnapshotMetaToRoom(rm);
          });
          return { mode: 'cloud', rooms: cloudRooms };
        } catch (err) {
          if (!isMissingTableError(err)) throw err;
        }
      }

      var rooms = loadLocalRooms()
        .filter(function (r) { return r.is_active !== false; })
        .map(function (r) { return applySnapshotMetaToRoom(r); });
      return { mode: 'local', rooms: rooms };
    }

    /* ---------------- 3) Find / Join Room by Code or ID ---------------- */
    async function joinRoomByCode(codeOrId) {
      var key = String(codeOrId || '').trim();
      if (!key) throw new Error('กรุณากรอกโค้ดห้อง');
      var me = getMe();

      if (useCloud()) {
        var sb = getSupabase();
        try {
          var isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key);
          var upper = key.toUpperCase().replace(/[^A-Z0-9-]/g, '');
          var room = null;

          // Prefer SECURITY DEFINER RPC (works even when live_rooms SELECT is restricted to members)
          if (typeof sb.rpc === 'function') {
            var rpcRes = await sb.rpc('join_live_room_by_code', { p_code: isUuid ? key : upper });
            if (!rpcRes.error && rpcRes.data) {
              room = Array.isArray(rpcRes.data) ? (rpcRes.data[0] || null) : rpcRes.data;
            } else if (rpcRes.error && !/could not find the function|does not exist|PGRST202|42883/i.test(String(rpcRes.error.message || rpcRes.error.code || ''))) {
              throw rpcRes.error;
            }
          }

          if (!room) {
            var q = sb
              .from('live_rooms')
              .select('*')
              .eq('is_active', true);
            if (isUuid) {
              q = q.eq('id', key);
            } else {
              q = q.eq('room_code', upper);
            }
            var res = await q.limit(1).maybeSingle();
            if (res.error) throw res.error;
            if (!res.data) throw new Error('ไม่พบห้องที่เปิดอยู่ด้วยโค้ดนี้');
            room = res.data;
            if (room.host_id !== me.id) {
              await sb
                .from('live_room_members')
                .upsert({ room_id: room.id, user_id: me.id, role: 'member', status: 'joined' }, { onConflict: 'room_id,user_id' });
            }
          }

          applySnapshotMetaToRoom(room);
          return { mode: 'cloud', room: room };
        } catch (err) {
          if (!isMissingTableError(err)) throw err;
        }
      }

      var rooms = loadLocalRooms();
      var upperCode = key.toUpperCase();
      var found = rooms.find(function (r) {
        return r.is_active !== false && (String(r.room_code || '').toUpperCase() === upperCode || r.id === key);
      });
      if (!found) throw new Error('ไม่พบห้องที่เปิดอยู่ด้วยโค้ดนี้');
      applySnapshotMetaToRoom(found);
      return { mode: 'local', room: found };
    }

    /* ---------------- 4) Invite More Members (Individual or Band Group) ---------------- */
    async function inviteMembers(roomId, userIds) {
      var me = getMe();
      var cleanIds = Array.from(new Set((userIds || []).filter(function (id) { return id && id !== me.id; })));
      if (!cleanIds.length) return { count: 0 };

      if (useCloud()) {
        var sb = getSupabase();
        try {
          var rows = cleanIds.map(function (uid) {
            return { room_id: roomId, user_id: uid, role: 'member', status: 'invited' };
          });
          var res = await sb.from('live_room_members').upsert(rows, { onConflict: 'room_id,user_id' });
          if (res.error) throw res.error;
          return { mode: 'cloud', count: cleanIds.length };
        } catch (err) {
          if (!isMissingTableError(err)) throw err;
        }
      }

      var rooms = loadLocalRooms();
      var room = rooms.find(function (r) { return r.id === roomId; });
      if (room) {
        var existing = Array.isArray(room.invited_user_ids) ? room.invited_user_ids : [];
        room.invited_user_ids = Array.from(new Set(existing.concat(cleanIds)));
        saveLocalRooms(rooms);
      }
      return { mode: 'local', count: cleanIds.length };
    }

    var reconnectTimer = null;
    var heartbeatTimer = null;
    var reconnectAttempts = 0;
    var lastFetchSyncAt = 0;
    var activeLifecycleCleanups = [];

    function clearRoomTimersAndListeners() {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      while (activeLifecycleCleanups.length) {
        var fn = activeLifecycleCleanups.pop();
        try { fn(); } catch (_) {}
      }
    }

    function detachActiveChannel() {
      if (activeChannel) {
        var ch = activeChannel;
        activeChannel = null;
        try {
          var sb = getSupabase();
          if (sb && typeof sb.removeChannel === 'function') {
            sb.removeChannel(ch);
          } else if (typeof ch.unsubscribe === 'function') {
            ch.unsubscribe();
          }
        } catch (_) {}
      }
    }

    /* ---------------- 5) Subscribe to Realtime Room Channel ---------------- */
    function unsubscribe() {
      activeRoomId = null;
      activeReconnectTriggerFn = null;
      reconnectAttempts = 0;
      clearRoomTimersAndListeners();
      detachActiveChannel();
      if (activeBroadcast) {
        try {
          activeBroadcast.postMessage({ type: 'presence_bye', clientTabId: clientTabId });
          activeBroadcast.close();
        } catch (_) {}
        activeBroadcast = null;
      }
      localPresenceMap.clear();
    }

    async function fetchLatestRoomState(roomId) {
      if (!roomId) return null;
      if (useCloud() && !String(roomId).startsWith('room-')) {
        var sb = getSupabase();
        try {
          var res = await sb
            .from('live_rooms')
            .select('id, room_code, name, host_id, setlist_id, setlist_snapshot, current_song_index, current_song_id, current_key_shift, is_active, updated_at')
            .eq('id', roomId)
            .maybeSingle();
          if (!res.error && res.data) {
            return applySnapshotMetaToRoom(res.data);
          }
        } catch (_) {}
        return null;
      }
      var rooms = loadLocalRooms();
      var localFound = rooms.find(function (r) { return r.id === roomId; }) || null;
      if (localFound) applySnapshotMetaToRoom(localFound);
      return localFound;
    }

    function subscribeToRoom(room, opts) {
      unsubscribe();
      if (!room || !room.id) return;
      activeRoomId = room.id;

      var me = getMe();
      var role = (opts && opts.role) || (room.host_id === me.id ? 'host' : 'member');
      var displayName = (opts && opts.displayName) || me.username || (role === 'host' ? 'Host' : 'สมาชิก');
      var onPresenceChange = opts && typeof opts.onPresenceChange === 'function' ? opts.onPresenceChange : function () {};
      var onStateSync = opts && typeof opts.onStateSync === 'function' ? opts.onStateSync : function () {};
      var onSetlistSync = opts && typeof opts.onSetlistSync === 'function' ? opts.onSetlistSync : function () {};
      var onRoomClosed = opts && typeof opts.onRoomClosed === 'function' ? opts.onRoomClosed : function () {};
      var onConnectionStatus = opts && typeof opts.onConnectionStatus === 'function' ? opts.onConnectionStatus : function () {};
      var getHostCurrentState = opts && typeof opts.getHostCurrentState === 'function' ? opts.getHostCurrentState : null;

      async function performCatchupSync(reason) {
        if (!activeRoomId || activeRoomId !== room.id) return false;
        var now = Date.now();
        if (reason === 'heartbeat' && now - lastFetchSyncAt < 3500) return false;
        lastFetchSyncAt = now;

        var latest = await fetchLatestRoomState(room.id);
        if (!latest || activeRoomId !== room.id) return false;
        if (latest.is_active === false) {
          onRoomClosed();
          return true;
        }
        if (Array.isArray(latest.setlist_snapshot) && latest.setlist_snapshot.length) {
          onSetlistSync(latest.setlist_snapshot);
        }
        onStateSync({
          current_song_index: latest.current_song_index,
          current_song_id: latest.current_song_id,
          current_key_shift: latest.current_key_shift,
          display_mode: latest.display_mode || undefined,
          accidental_mode: latest.accidental_mode || undefined,
          room_tabs: Array.isArray(latest.room_tabs) ? latest.room_tabs : undefined,
          active_tab_id: latest.active_tab_id || undefined,
          source: reason || 'catchup'
        });
        return true;
      }

      // Cloud Supabase Realtime (Presence + Broadcast + Postgres Changes + Auto-Reconnect + Watchdog)
      if (useCloud() && !String(room.id).startsWith('room-')) {
        var isConnecting = false;
        var hostRebroadcastTimer = null;

        function scheduleReconnect(why) {
          if (!activeRoomId || activeRoomId !== room.id) return;
          if (reconnectTimer) return;
          onConnectionStatus('reconnecting', why || '');
          var delay = Math.min(8000, 900 * Math.pow(1.6, Math.min(reconnectAttempts, 5)));
          reconnectAttempts++;
          reconnectTimer = setTimeout(function () {
            reconnectTimer = null;
            if (!activeRoomId || activeRoomId !== room.id) return;
            openCloudChannel('reconnect');
          }, delay);
        }

        var connectTimeoutTimer = null;
        function clearConnectTimeout() {
          if (connectTimeoutTimer) {
            clearTimeout(connectTimeoutTimer);
            connectTimeoutTimer = null;
          }
        }

        function openCloudChannel(trigger, forceReopen) {
          if (!activeRoomId || activeRoomId !== room.id) return;
          if (isConnecting && !forceReopen) return;
          if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          clearConnectTimeout();
          isConnecting = true;
          detachActiveChannel();

          var sb = getSupabase();
          if (!sb) {
            isConnecting = false;
            scheduleReconnect('no_client');
            return;
          }

          onConnectionStatus(trigger === 'init' ? 'connecting' : 'reconnecting', trigger);
          var channelName = 'live-room:' + room.id;
          var ch = sb.channel(channelName, {
            config: {
              presence: { key: me.id + ':' + clientTabId },
              broadcast: { self: false }
            }
          });

          function emitPresenceList() {
            var presenceState = ch.presenceState();
            var online = [];
            var seen = new Set();
            Object.keys(presenceState || {}).forEach(function (k) {
              var arr = presenceState[k];
              if (!Array.isArray(arr)) return;
              arr.forEach(function (entry) {
                var dedupeKey = entry.user_id + ':' + (entry.tab_id || k);
                if (seen.has(dedupeKey)) return;
                seen.add(dedupeKey);
                online.push({
                  user_id: entry.user_id,
                  username: entry.username || 'สมาชิก',
                  role: entry.role || 'member',
                  online_at: entry.online_at
                });
              });
            });
            onPresenceChange(online);
          }

          ch.on('presence', { event: 'sync' }, emitPresenceList);

          ch.on('presence', { event: 'join' }, function (joinPayload) {
            emitPresenceList();
            // When a band member joins or reconnects, Host immediately re-broadcasts current state (including display_mode)
            if (role === 'host' && getHostCurrentState) {
              var joinedPresences = (joinPayload && joinPayload.newPresences) || [];
              var otherJoined = joinedPresences.some(function (p) { return p && p.tab_id !== clientTabId; });
              if (otherJoined) {
                if (hostRebroadcastTimer) clearTimeout(hostRebroadcastTimer);
                hostRebroadcastTimer = setTimeout(function () {
                  if (!activeChannel || activeChannel !== ch) return;
                  var st = getHostCurrentState();
                  if (st) {
                    try {
                      ch.send({
                        type: 'broadcast',
                        event: 'room_state_sync',
                        payload: {
                          current_song_index: Number(st.current_song_index) || 0,
                          current_song_id: st.current_song_id || null,
                          current_key_shift: clampDbShift(st.current_key_shift),
                          display_mode: st.display_mode || 'image',
                          accidental_mode: normalizeAccidentalMode(st.accidental_mode),
                          room_tabs: Array.isArray(st.room_tabs) ? sanitizeRoomTabs(st.room_tabs) : undefined,
                          active_tab_id: st.active_tab_id || undefined,
                          source: 'host_welcome',
                          ts: Date.now()
                        }
                      });
                    } catch (_) {}
                  }
                }, 250);
              }
            }
          });

          ch.on('broadcast', { event: 'room_state_sync' }, function (msg) {
            if (msg && msg.payload) {
              onStateSync(msg.payload);
            }
          });

          ch.on('broadcast', { event: 'setlist_sync' }, function (msg) {
            if (msg && msg.payload && Array.isArray(msg.payload.setlist_snapshot)) {
              onSetlistSync(msg.payload.setlist_snapshot);
            }
          });

          ch.on('broadcast', { event: 'room_closed' }, function () {
            onRoomClosed();
          });

          ch.on('broadcast', { event: 'member_request_sync' }, function () {
            if (role === 'host' && getHostCurrentState && activeChannel === ch) {
              var st = getHostCurrentState();
              if (st) {
                try {
                  ch.send({
                    type: 'broadcast',
                    event: 'room_state_sync',
                    payload: {
                      current_song_index: Number(st.current_song_index) || 0,
                      current_song_id: st.current_song_id || null,
                      current_key_shift: clampDbShift(st.current_key_shift),
                      display_mode: st.display_mode || 'image',
                      accidental_mode: normalizeAccidentalMode(st.accidental_mode),
                      room_tabs: Array.isArray(st.room_tabs) ? sanitizeRoomTabs(st.room_tabs) : undefined,
                      active_tab_id: st.active_tab_id || undefined,
                      source: 'host_reply',
                      ts: Date.now()
                    }
                  });
                } catch (_) {}
              }
            }
          });

          ch.on(
            'postgres_changes',
            { event: 'UPDATE', schema: 'public', table: 'live_rooms', filter: 'id=eq.' + room.id },
            function (payload) {
              var row = payload && payload.new;
              if (!row) return;
              if (row.is_active === false) {
                onRoomClosed();
                return;
              }
              // Host already owns authoritative UI state; ignore async DB echoes so rapid MIDI steps never jump backwards
              if (role === 'host') return;
              if (Array.isArray(row.setlist_snapshot)) {
                onSetlistSync(row.setlist_snapshot);
              }
              var snapMeta = extractSnapshotRoomMeta(row.setlist_snapshot);
              var resolvedRowShift = (typeof snapMeta.key_shift === 'number' && Math.abs(snapMeta.key_shift) === 12 && Math.abs(Number(row.current_key_shift) || 0) === 11)
                ? snapMeta.key_shift
                : row.current_key_shift;
              onStateSync({
                current_song_index: row.current_song_index,
                current_song_id: row.current_song_id,
                current_key_shift: resolvedRowShift,
                display_mode: row.display_mode || snapMeta.display_mode || undefined,
                accidental_mode: row.accidental_mode || snapMeta.accidental_mode || undefined,
                room_tabs: Array.isArray(snapMeta.room_tabs) ? snapMeta.room_tabs : undefined,
                active_tab_id: snapMeta.active_tab_id || undefined,
                source: 'db'
              });
            }
          );

          activeChannel = ch;
          connectTimeoutTimer = setTimeout(function () {
            if (activeChannel === ch && isConnecting) {
              isConnecting = false;
              scheduleReconnect('connect_timeout');
            }
          }, 10000);

          try {
            ch.subscribe(async function (status) {
              if (activeChannel !== ch) return;
              clearConnectTimeout();
              isConnecting = false;
              if (status === 'SUBSCRIBED') {
                var wasReconnect = reconnectAttempts > 0 || trigger !== 'init';
                reconnectAttempts = 0;
                onConnectionStatus('connected', wasReconnect ? 'reconnected' : 'init');
                try {
                  await ch.track({
                    user_id: me.id,
                    tab_id: clientTabId,
                    username: displayName,
                    role: role,
                    online_at: new Date().toISOString()
                  });
                } catch (_) {}
                if (role !== 'host') {
                  // Immediately pull latest DB state + ask Host for live display_mode
                  performCatchupSync(wasReconnect ? 'reconnected' : 'initial_sync');
                  try {
                    ch.send({ type: 'broadcast', event: 'member_request_sync', payload: { ts: Date.now() } });
                  } catch (_) {}
                }
              } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
                scheduleReconnect(status);
              }
            });
          } catch (subErr) {
            clearConnectTimeout();
            isConnecting = false;
            scheduleReconnect('subscribe_throw');
          }
        }

        activeReconnectTriggerFn = function (why) {
          if (!activeRoomId || activeRoomId !== room.id) return;
          var force = why === 'manual_resync' || why === 'online';
          var chState = activeChannel && activeChannel.state;
          if (force || !activeChannel || (chState && chState !== 'joined' && chState !== 'joining')) {
            reconnectAttempts = 0;
            openCloudChannel(why || 'manual_resync', force);
          }
        };

        openCloudChannel('init', false);

        // Watchdog Heartbeat Polling every 4.5s for both Host (channel health) and Members (DB catch-up + channel health)
        heartbeatTimer = setInterval(function () {
          if (!activeRoomId || activeRoomId !== room.id) return;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            onConnectionStatus('offline', 'navigator_offline');
            return;
          }
          var chState = activeChannel && activeChannel.state;
          if (!activeChannel || (chState && chState !== 'joined' && chState !== 'joining')) {
            scheduleReconnect('watchdog');
          }
          if (role !== 'host') {
            performCatchupSync('heartbeat');
          }
        }, 4500);

        if (typeof window !== 'undefined') {
          var onWinOnline = function () {
            if (!activeRoomId || activeRoomId !== room.id) return;
            reconnectAttempts = 0;
            openCloudChannel('online', true);
          };
          var onWinOffline = function () {
            if (!activeRoomId || activeRoomId !== room.id) return;
            onConnectionStatus('offline', 'offline');
          };
          var onVisChange = function () {
            if (!activeRoomId || activeRoomId !== room.id) return;
            if (document.visibilityState === 'visible') {
              if (role !== 'host') performCatchupSync('visibility');
              var chState = activeChannel && activeChannel.state;
              if (!activeChannel || (chState && chState !== 'joined' && chState !== 'joining')) {
                reconnectAttempts = 0;
                openCloudChannel('visibility_reconnect', true);
              } else if (role !== 'host' && activeChannel && typeof activeChannel.send === 'function') {
                try {
                  activeChannel.send({ type: 'broadcast', event: 'member_request_sync', payload: { ts: Date.now() } });
                } catch (_) {}
              }
            }
          };
          window.addEventListener('online', onWinOnline);
          window.addEventListener('offline', onWinOffline);
          document.addEventListener('visibilitychange', onVisChange);
          activeLifecycleCleanups.push(function () {
            clearConnectTimeout();
            window.removeEventListener('online', onWinOnline);
            window.removeEventListener('offline', onWinOffline);
            document.removeEventListener('visibilitychange', onVisChange);
            if (hostRebroadcastTimer) clearTimeout(hostRebroadcastTimer);
          });
        }
        return;
      }

      // Local / Offline Cross-Tab Realtime via BroadcastChannel + Watchdog
      onConnectionStatus('connected', 'local');
      var myPresence = {
        clientTabId: clientTabId,
        user_id: role === 'host' ? me.id : (me.id + '-' + clientTabId.slice(-4)),
        username: displayName,
        role: role,
        online_at: new Date().toISOString()
      };
      localPresenceMap.set(clientTabId, myPresence);
      onPresenceChange(Array.from(localPresenceMap.values()));

      if (typeof BroadcastChannel !== 'undefined') {
        var bc = new BroadcastChannel('mellowchords-live-room-' + room.id);
        bc.onmessage = function (ev) {
          var data = ev && ev.data;
          if (!data || data.clientTabId === clientTabId) return;

          if (data.type === 'presence_hello') {
            if (data.member) {
              localPresenceMap.set(data.clientTabId, data.member);
              onPresenceChange(Array.from(localPresenceMap.values()));
            }
            bc.postMessage({ type: 'presence_pong', clientTabId: clientTabId, member: myPresence });
            if (role === 'host' && getHostCurrentState) {
              var st = getHostCurrentState();
              if (st) {
                bc.postMessage({
                  type: 'room_state_sync',
                  clientTabId: clientTabId,
                  payload: {
                    current_song_index: Number(st.current_song_index) || 0,
                    current_song_id: st.current_song_id || null,
                    current_key_shift: clampDbShift(st.current_key_shift),
                    display_mode: st.display_mode || 'image',
                    accidental_mode: normalizeAccidentalMode(st.accidental_mode),
                    room_tabs: Array.isArray(st.room_tabs) ? sanitizeRoomTabs(st.room_tabs) : undefined,
                    active_tab_id: st.active_tab_id || undefined,
                    source: 'host_welcome',
                    ts: Date.now()
                  }
                });
              }
            }
          } else if (data.type === 'member_request_sync') {
            if (role === 'host' && getHostCurrentState) {
              var curSt = getHostCurrentState();
              if (curSt) {
                bc.postMessage({
                  type: 'room_state_sync',
                  clientTabId: clientTabId,
                  payload: {
                    current_song_index: Number(curSt.current_song_index) || 0,
                    current_song_id: curSt.current_song_id || null,
                    current_key_shift: clampDbShift(curSt.current_key_shift),
                    display_mode: curSt.display_mode || 'image',
                    accidental_mode: normalizeAccidentalMode(curSt.accidental_mode),
                    room_tabs: Array.isArray(curSt.room_tabs) ? sanitizeRoomTabs(curSt.room_tabs) : undefined,
                    active_tab_id: curSt.active_tab_id || undefined,
                    source: 'host_reply',
                    ts: Date.now()
                  }
                });
              }
            }
          } else if (data.type === 'presence_pong') {
            if (data.member) {
              localPresenceMap.set(data.clientTabId, data.member);
              onPresenceChange(Array.from(localPresenceMap.values()));
            }
          } else if (data.type === 'presence_bye') {
            localPresenceMap.delete(data.clientTabId);
            onPresenceChange(Array.from(localPresenceMap.values()));
          } else if (data.type === 'room_state_sync' && data.payload) {
            onStateSync(data.payload);
          } else if (data.type === 'setlist_sync' && data.payload && Array.isArray(data.payload.setlist_snapshot)) {
            onSetlistSync(data.payload.setlist_snapshot);
          } else if (data.type === 'room_closed') {
            onRoomClosed();
          }
        };
        bc.postMessage({ type: 'presence_hello', clientTabId: clientTabId, member: myPresence });
        activeBroadcast = bc;
      }

      if (role !== 'host') {
        heartbeatTimer = setInterval(function () {
          if (!activeRoomId || activeRoomId !== room.id) return;
          performCatchupSync('heartbeat');
        }, 4000);
      }
    }

    /* ---------------- 6) Broadcast & Persist Host Room State ---------------- */
    async function broadcastRoomState(room, nextState) {
      if (!room || !room.id) return;
      var safeShift = clampDbShift(nextState.current_key_shift);
      var resolvedMode = nextState.display_mode === 'text' ? 'text' : (nextState.display_mode === 'image' ? 'image' : (room.display_mode || 'image'));
      var resolvedAccidental = nextState.accidental_mode
        ? normalizeAccidentalMode(nextState.accidental_mode)
        : normalizeAccidentalMode(room.accidental_mode);
      var resolvedTabs = Array.isArray(nextState.room_tabs)
        ? sanitizeRoomTabs(nextState.room_tabs)
        : (Array.isArray(room.room_tabs) ? sanitizeRoomTabs(room.room_tabs) : undefined);
      var resolvedActiveTabId = nextState.active_tab_id !== undefined
        ? (nextState.active_tab_id || null)
        : (room.active_tab_id || null);

      var payload = {
        current_song_index: Number(nextState.current_song_index) || 0,
        current_song_id: nextState.current_song_id || null,
        current_key_shift: safeShift,
        display_mode: resolvedMode,
        accidental_mode: resolvedAccidental,
        room_tabs: resolvedTabs,
        active_tab_id: resolvedActiveTabId,
        source: nextState.source || 'ui',
        ts: Date.now()
      };
      room.display_mode = resolvedMode;
      room.accidental_mode = resolvedAccidental;
      if (resolvedTabs) room.room_tabs = resolvedTabs;
      room.active_tab_id = resolvedActiveTabId;
      room.current_key_shift = safeShift;

      if (Array.isArray(room.setlist_snapshot) && room.setlist_snapshot.length) {
        stampRoomMetaOnSnapshot(room.setlist_snapshot, {
          display_mode: resolvedMode,
          accidental_mode: resolvedAccidental,
          room_tabs: resolvedTabs,
          active_tab_id: resolvedActiveTabId,
          current_key_shift: safeShift
        });
      }
      try { localStorage.setItem('mellowchords.liveroom.mode.' + room.id, resolvedMode); } catch (_) {}

      // 1) Ultra-low-latency Broadcast
      if (activeChannel && typeof activeChannel.send === 'function') {
        try {
          activeChannel.send({
            type: 'broadcast',
            event: 'room_state_sync',
            payload: payload
          });
        } catch (_) {}
      }
      if (activeBroadcast) {
        try {
          activeBroadcast.postMessage({
            type: 'room_state_sync',
            clientTabId: clientTabId,
            payload: payload
          });
        } catch (_) {}
      }

      // 2) Persist authoritative state
      if (useCloud() && !String(room.id).startsWith('room-')) {
        var sb = getSupabase();
        try {
          var dbUpdate = {
            current_song_index: payload.current_song_index,
            current_song_id: payload.current_song_id,
            current_key_shift: clampPgColumnShift(safeShift)
          };
          var shouldPersistSnapshotMeta = Boolean(
            nextState.persistSnapshot ||
            nextState.source === 'display_mode' ||
            nextState.source === 'accidental_mode' ||
            nextState.source === 'tab_switch' ||
            nextState.source === 'tab_update' ||
            nextState.source === 'key' ||
            nextState.source === 'host_manual_push' ||
            Math.abs(safeShift) === 12
          );
          if (shouldPersistSnapshotMeta && Array.isArray(room.setlist_snapshot) && room.setlist_snapshot.length) {
            dbUpdate.setlist_snapshot = room.setlist_snapshot;
          }
          var stateDbRes = await sb
            .from('live_rooms')
            .update(dbUpdate)
            .eq('id', room.id);
          if (stateDbRes && stateDbRes.error) {
            console.warn('[LiveRoom] broadcastRoomState DB update failed:', stateDbRes.error);
          }
        } catch (stateDbErr) {
          console.warn('[LiveRoom] broadcastRoomState DB exception:', stateDbErr);
        }
      } else {
        var rooms = loadLocalRooms();
        var target = rooms.find(function (r) { return r.id === room.id; });
        if (target) {
          target.current_song_index = payload.current_song_index;
          target.current_song_id = payload.current_song_id;
          target.current_key_shift = safeShift;
          target.display_mode = resolvedMode;
          target.accidental_mode = resolvedAccidental;
          if (resolvedTabs) target.room_tabs = resolvedTabs;
          target.active_tab_id = resolvedActiveTabId;
          if (Array.isArray(target.setlist_snapshot) && target.setlist_snapshot.length) {
            // Also keep per-song shift in local snapshot aligned with current song
            var sIdx = payload.current_song_index;
            if (target.setlist_snapshot[sIdx] && (!payload.current_song_id || target.setlist_snapshot[sIdx].id === payload.current_song_id)) {
              target.setlist_snapshot[sIdx].shift = safeShift;
            }
            stampRoomMetaOnSnapshot(target.setlist_snapshot, {
              display_mode: resolvedMode,
              accidental_mode: resolvedAccidental,
              room_tabs: resolvedTabs,
              active_tab_id: resolvedActiveTabId,
              current_key_shift: safeShift
            });
          }
          target.updated_at = new Date().toISOString();
          saveLocalRooms(rooms);
        }
      }
    }

    /* ---------------- 6B) Broadcast & Persist Updated Room Setlist ---------- */
    async function broadcastRoomSetlist(room, rawSongs) {
      if (!room || !room.id) return [];
      var snapshot = sanitizeSongSnapshot(rawSongs, {
        display_mode: room.display_mode || 'image',
        accidental_mode: room.accidental_mode || 'auto',
        room_tabs: Array.isArray(room.room_tabs) ? room.room_tabs : undefined,
        active_tab_id: room.active_tab_id || null,
        current_key_shift: typeof room.current_key_shift === 'number' ? room.current_key_shift : 0
      });
      var payload = {
        setlist_snapshot: snapshot,
        ts: Date.now()
      };

      if (activeChannel && typeof activeChannel.send === 'function') {
        try {
          activeChannel.send({
            type: 'broadcast',
            event: 'setlist_sync',
            payload: payload
          });
        } catch (_) {}
      }
      if (activeBroadcast) {
        try {
          activeBroadcast.postMessage({
            type: 'setlist_sync',
            clientTabId: clientTabId,
            payload: payload
          });
        } catch (_) {}
      }

      if (useCloud() && !String(room.id).startsWith('room-')) {
        var sb = getSupabase();
        var setDbRes = await sb
          .from('live_rooms')
          .update({ setlist_snapshot: snapshot })
          .eq('id', room.id);
        if (setDbRes && setDbRes.error) {
          throw new Error(setDbRes.error.message || 'บันทึกเซ็ตลิสต์ลงฐานข้อมูลไม่สำเร็จ');
        }
      } else {
        var rooms = loadLocalRooms();
        var target = rooms.find(function (r) { return r.id === room.id; });
        if (target) {
          target.setlist_snapshot = snapshot;
          if (Array.isArray(room.room_tabs)) target.room_tabs = sanitizeRoomTabs(room.room_tabs);
          if (room.active_tab_id !== undefined) target.active_tab_id = room.active_tab_id;
          if (room.display_mode) target.display_mode = room.display_mode;
          if (room.accidental_mode) target.accidental_mode = room.accidental_mode;
          target.updated_at = new Date().toISOString();
          saveLocalRooms(rooms);
        }
      }
      return snapshot;
    }

    /* ---------------- 7) Close Room (Host) ---------------- */
    async function closeRoom(room) {
      if (!room || !room.id) return;

      if (activeChannel && typeof activeChannel.send === 'function') {
        try {
          activeChannel.send({ type: 'broadcast', event: 'room_closed', payload: { ts: Date.now() } });
        } catch (_) {}
      }
      if (activeBroadcast) {
        try {
          activeBroadcast.postMessage({ type: 'room_closed', clientTabId: clientTabId });
        } catch (_) {}
      }

      if (useCloud() && !String(room.id).startsWith('room-')) {
        var sb = getSupabase();
        var closeDbRes = await sb.from('live_rooms').update({ is_active: false }).eq('id', room.id);
        if (closeDbRes && closeDbRes.error) {
          console.warn('[LiveRoom] closeRoom DB update failed:', closeDbRes.error);
        }
      } else {
        var rooms = loadLocalRooms();
        var target = rooms.find(function (r) { return r.id === room.id; });
        if (target) {
          target.is_active = false;
          target.updated_at = new Date().toISOString();
          saveLocalRooms(rooms);
        }
      }

      unsubscribe();
    }

    async function forceResyncRoom(room) {
      var rid = (room && room.id) || activeRoomId;
      if (!rid) return null;
      if (typeof activeReconnectTriggerFn === 'function') {
        try { activeReconnectTriggerFn('manual_resync'); } catch (_) {}
      }
      var latest = await fetchLatestRoomState(rid);
      if (activeChannel && typeof activeChannel.send === 'function') {
        try {
          activeChannel.send({ type: 'broadcast', event: 'member_request_sync', payload: { ts: Date.now() } });
        } catch (_) {}
      }
      if (activeBroadcast) {
        try {
          activeBroadcast.postMessage({ type: 'member_request_sync', clientTabId: clientTabId, ts: Date.now() });
        } catch (_) {}
      }
      return latest;
    }

    return {
      getMe: getMe,
      useCloud: useCloud,
      createRoom: createRoom,
      listMyRooms: listMyRooms,
      joinRoomByCode: joinRoomByCode,
      inviteMembers: inviteMembers,
      subscribeToRoom: subscribeToRoom,
      broadcastRoomState: broadcastRoomState,
      broadcastRoomSetlist: broadcastRoomSetlist,
      fetchLatestRoomState: fetchLatestRoomState,
      forceResyncRoom: forceResyncRoom,
      closeRoom: closeRoom,
      unsubscribe: unsubscribe,
      getActiveRoomId: function () { return activeRoomId; }
    };
  }

  root.MellowLiveRoomService = {
    createService: createService
  };
})(typeof window !== 'undefined' ? window : globalThis);
