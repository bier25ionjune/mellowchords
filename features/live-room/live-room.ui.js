/* ==============================================================================
 * Mellow Chords — Real-time Live Room UI Controller
 * Zero-Build Vanilla ES6+ Classic Browser Script (IIFE)
 * Supports Host Setlist Sync, 1-Click Band Group Invite, Presence, Key Sync,
 * and MIDI Footswitch Integration (Host syncs all / Member locked or local)
 * Exposes: window.MellowLiveRoomUI
 * ============================================================================== */
(function (root) {
  'use strict';

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function normShift(n) {
    var x = Math.trunc(Number(n) || 0);
    if (x > 12) return 12;
    if (x < -12) return -12;
    return x;
  }

  function createLiveRoomUI(options) {
    var service = options.service;
    var friendsService = options.friendsService;
    var getSetlists = typeof options.getSetlists === 'function' ? options.getSetlists : function () { return []; };
    var getSongbook = typeof options.getSongbook === 'function' ? options.getSongbook : function () { return []; };
    var resolveImageUrl = typeof options.resolveImageUrl === 'function' ? options.resolveImageUrl : null;
    var cacheImageUrl = typeof options.cacheImageUrl === 'function' ? options.cacheImageUrl : null;
    var prewarmSongs = typeof options.prewarmSongs === 'function' ? options.prewarmSongs : null;
    var onQuickMove = typeof options.onQuickMove === 'function' ? options.onQuickMove : null;
    var onPrepareSetlistImages = typeof options.onPrepareSetlistImages === 'function' ? options.onPrepareSetlistImages : null;
    var onRefetchSongImage = typeof options.onRefetchSongImage === 'function' ? options.onRefetchSongImage : null;
    var transposeText = typeof options.transposeText === 'function' ? options.transposeText : function (t) { return t; };
    var transposeChord = typeof options.transposeChord === 'function' ? options.transposeChord : function (c) { return c; };
    var renderChordHtml = typeof options.renderChordHtml === 'function' ? options.renderChordHtml : null;
    var onChordClick = typeof options.onChordClick === 'function' ? options.onChordClick : null;
    var onAddSongRequest = typeof options.onAddSongRequest === 'function' ? options.onAddSongRequest : null;
    var onOpenLightbox = typeof options.onOpenLightbox === 'function' ? options.onOpenLightbox : null;
    var onUpdateLightboxImage = typeof options.onUpdateLightboxImage === 'function' ? options.onUpdateLightboxImage : null;
    var onToast = typeof options.onToast === 'function' ? options.onToast : function () {};

    var rootEl = null;
    var activeRoom = null;
    var isHost = false;
    var localOverride = false;
    var localSongIndex = 0;
    var localKeyShift = 0;
    var accidentalMode = 'auto'; // 'auto' | 'sharp' | 'flat'
    var displayMode = 'image'; // 'image' (Image-first default) | 'text'
    var stageWide = false;     // iPad stage toggle: hide sidebar for full-screen chord sheet
    var floatingCollapsed = false;
    var setlistSearchQuery = '';
    var floatSearchQuery = '';
    var setlistBulkMode = false;
    var setlistSelectedIndices = new Set();
    var setlistReorderMode = false;
    var roomSetlistCustomized = false;
    var reorderSeq = 0;
    var isDraggingSetlist = false;
    var deferredRenderAfterDrag = false;
    var autoRecoveryInFlight = new Map();
    var autoRecoveryAttempts = new Map();
    var lastScrolledSongIdx = -1;
    var connectionStatus = 'connected'; // 'connected' | 'connecting' | 'reconnecting' | 'offline'
    var onlineMembers = [];
    var myRooms = [];
    var friends = [];
    var bandGroups = [];
    var preselectedGroupId = null;
    var selectedFriendIds = new Set();

    function matchesSongQuery(song, idx, rawQuery) {
      var q = String(rawQuery || '').trim().toLowerCase();
      if (!q) return true;
      var tokens = q.split(/\s+/).filter(Boolean);
      if (!tokens.length) return true;
      var num = String(idx + 1);
      var hay = (
        num + ' #' + num + ' ' +
        (song && song.title ? song.title : '') + ' ' +
        (song && song.artist ? song.artist : '') + ' ' +
        (song && song.key ? song.key : '') + ' ' +
        (song && song.original_key ? song.original_key : '') + ' ' +
        (song && song.targetKey ? song.targetKey : '')
      ).toLowerCase();
      return tokens.every(function (t) { return hay.indexOf(t) !== -1; });
    }

    function getRecoveryKey(roomId, song, fallbackIdx) {
      var rid = roomId || (activeRoom && activeRoom.id) || 'room';
      var sid = (song && (song.id || song.title)) || String(fallbackIdx || 0);
      return rid + ':' + sid;
    }

    function getSnapshotSongs() {
      return activeRoom && Array.isArray(activeRoom.setlist_snapshot)
        ? activeRoom.setlist_snapshot
        : [];
    }

    function getDisplayedIndex() {
      var songs = getSnapshotSongs();
      var idx = localOverride ? localSongIndex : (activeRoom ? activeRoom.current_song_index : 0);
      return Math.max(0, Math.min(songs.length - 1, Number(idx) || 0));
    }

    function getDisplayedShift() {
      return normShift(localOverride ? localKeyShift : (activeRoom ? activeRoom.current_key_shift : 0));
    }

    async function refreshLobbyData() {
      try {
        var results = await Promise.all([
          service.listMyRooms(),
          friendsService ? friendsService.listFriendships() : Promise.resolve({ items: [] }),
          friendsService ? friendsService.listBandGroups() : Promise.resolve({ groups: [] })
        ]);
        myRooms = results[0].rooms || [];
        friends = (results[1].items || [])
          .filter(function (f) { return f.status === 'accepted'; })
          .map(function (f) { return f.otherUser; });
        bandGroups = results[2].groups || [];

        if (preselectedGroupId) {
          applyBandGroupSelection(preselectedGroupId, true);
        }
      } catch (err) {
        onToast('โหลดข้อมูล Live Room ไม่สำเร็จ: ' + (err.message || err), true);
      }
      render();
    }

    function applyBandGroupSelection(groupId, silent) {
      preselectedGroupId = groupId || null;
      var group = bandGroups.find(function (g) { return g.id === groupId; });
      if (!group) return;
      var me = service.getMe();
      group.members.forEach(function (m) {
        if (m.user_id && m.user_id !== me.id) {
          selectedFriendIds.add(m.user_id);
        }
      });
      if (!silent) {
        onToast('ดึงสมาชิกทั้งวง "' + group.name + '" (' + group.members.length + ' คน) เข้าคำเชิญแล้ว 🎸');
      }
    }

    function enterRoom(room, opts) {
      var me = service.getMe();
      activeRoom = room;
      var forceRole = opts && opts.forceRole;
      isHost = forceRole ? (forceRole === 'host') : (room.host_id === me.id);
      localOverride = false;
      localSongIndex = Number(room.current_song_index) || 0;
      localKeyShift = normShift(room.current_key_shift || 0);
      setlistBulkMode = false;
      setlistReorderMode = false;
      setlistSearchQuery = '';
      floatSearchQuery = '';
      roomSetlistCustomized = false;
      setlistSelectedIndices.clear();
      autoRecoveryAttempts.clear();
      lastScrolledSongIdx = -1;
      connectionStatus = 'connecting';
      var savedMode = '';
      try { savedMode = localStorage.getItem('mellowchords.liveroom.mode.' + room.id) || ''; } catch (_) {}
      displayMode = (room.display_mode === 'text' || room.display_mode === 'image')
        ? room.display_mode
        : ((savedMode === 'text' || savedMode === 'image') ? savedMode : 'image');
      activeRoom.display_mode = displayMode;
      onlineMembers = [];

      service.subscribeToRoom(room, {
        role: isHost ? 'host' : 'member',
        displayName: (opts && opts.displayName) || (isHost ? (me.username || 'Host') : (me.username || 'สมาชิก')),
        getHostCurrentState: function () {
          if (!activeRoom) return null;
          var songs = getSnapshotSongs();
          var idx = activeRoom.current_song_index || 0;
          return {
            current_song_index: idx,
            current_song_id: activeRoom.current_song_id || (songs[idx] && songs[idx].id) || null,
            current_key_shift: activeRoom.current_key_shift || 0,
            display_mode: displayMode || activeRoom.display_mode || 'image'
          };
        },
        onConnectionStatus: function (status, why) {
          var prev = connectionStatus;
          connectionStatus = status || 'connected';
          renderOnlineBar();
          if (status === 'connected' && prev === 'reconnecting' && why === 'reconnected') {
            onToast('🟢 เชื่อมต่อห้อง Live กลับอัตโนมัติและซิงก์คอร์ดล่าสุดแล้ว');
          }
        },
        onPresenceChange: function (members) {
          onlineMembers = members || [];
          renderOnlineBar();
        },
        onStateSync: function (payload) {
          if (!activeRoom || !payload) return;
          var songs = getSnapshotSongs();
          var nextIdx = Math.max(0, Math.min(songs.length - 1, Number(payload.current_song_index) || 0));
          if (payload.current_song_id && songs.length) {
            var idIdx = songs.findIndex(function (s) { return s && s.id === payload.current_song_id; });
            if (idIdx >= 0) nextIdx = idIdx;
          }
          var nextShift = normShift(payload.current_key_shift || 0);
          var nextMode = (payload.display_mode === 'text' || payload.display_mode === 'image') ? payload.display_mode : null;
          var songChanged = nextIdx !== activeRoom.current_song_index;
          var keyChanged = nextShift !== activeRoom.current_key_shift;
          var modeChanged = Boolean(nextMode && nextMode !== activeRoom.display_mode);

          // Skip redundant DOM re-render and lightbox resets on identical state broadcasts/echoes
          if (!songChanged && !keyChanged && !modeChanged) {
            return;
          }

          activeRoom.current_song_index = nextIdx;
          activeRoom.current_song_id = payload.current_song_id || (songs[nextIdx] && songs[nextIdx].id) || null;
          activeRoom.current_key_shift = nextShift;
          if (nextMode) {
            activeRoom.display_mode = nextMode;
            try { localStorage.setItem('mellowchords.liveroom.mode.' + activeRoom.id, nextMode); } catch (_) {}
          }

          if (!localOverride) {
            localSongIndex = nextIdx;
            localKeyShift = nextShift;
            if (nextMode) displayMode = nextMode;
            var isSilentCatchup = payload.source === 'heartbeat' || payload.source === 'initial_sync' || payload.source === 'host_welcome' || payload.source === 'host_reply';
            if (songChanged && songs[nextIdx]) {
              onToast('⚡ ซิงก์เพลงจาก Host: ' + songs[nextIdx].title + (payload.source === 'midi' ? ' (🎹 MIDI)' : ''));
            } else if (!isSilentCatchup && modeChanged) {
              onToast('⚡ Host เปลี่ยนโหมดแสดงผลเป็น: ' + (nextMode === 'image' ? '🖼️ รูปภาพทั้งหมด' : '📝 รูปแบบ Text'));
            } else if (!isSilentCatchup && keyChanged) {
              onToast('⚡ ซิงก์คีย์จาก Host: ' + (nextShift >= 0 ? '+' + nextShift : nextShift));
            }
          }
          render();
          if (!localOverride && songs[nextIdx] && (songChanged || modeChanged)) {
            syncLightboxToSong(songs[nextIdx], nextIdx);
          }
        },
        onSetlistSync: function (updatedSnapshot) {
          if (!activeRoom || !Array.isArray(updatedSnapshot)) return;
          var prevSongs = getSnapshotSongs();
          var prevDisplayedIdx = getDisplayedIndex();
          var prevDisplayedSong = prevSongs[prevDisplayedIdx] || null;
          var prevDisplayedId = (prevDisplayedSong && prevDisplayedSong.id) || activeRoom.current_song_id || null;
          var mergedSnapshot = mergePreservingLocalMedia(prevSongs, updatedSnapshot);
          var prevSig = buildSetlistSig(prevSongs);
          var nextSig = buildSetlistSig(mergedSnapshot);
          if (prevSig === nextSig) return;

          var prevLen = prevSongs.length;
          activeRoom.setlist_snapshot = mergedSnapshot;

          // Keep currently displayed song index aligned by song ID when Host reorders the setlist
          if (prevDisplayedId && mergedSnapshot.length) {
            var alignedIdx = mergedSnapshot.findIndex(function (s) { return s && s.id === prevDisplayedId; });
            if (alignedIdx >= 0) {
              if (!localOverride) activeRoom.current_song_index = alignedIdx;
              localSongIndex = alignedIdx;
            }
          }

          if (mergedSnapshot.length > prevLen && prevLen > 0) {
            var added = mergedSnapshot[mergedSnapshot.length - 1];
            onToast('⚡ Host เพิ่มเพลงเข้าเซ็ต: ' + (added ? added.title : 'เพลงใหม่'));
          }
          if (isDraggingSetlist) {
            deferredRenderAfterDrag = true;
            return;
          }
          render();
          var dIdx = getDisplayedIndex();
          var curAfter = mergedSnapshot[dIdx] || null;
          if (curAfter) {
            var sameSong = Boolean(prevDisplayedId && curAfter.id === prevDisplayedId);
            if (sameSong && onUpdateLightboxImage) {
              onUpdateLightboxImage('', { songs: mergedSnapshot, currentIndex: dIdx, keepImage: true });
            } else {
              syncLightboxToSong(curAfter, dIdx);
            }
          }
        },
        onRoomClosed: function () {
          onToast('ห้อง Live Room ถูกปิดโดย Host แล้ว');
          leaveRoom();
        }
      });

      render();
      if (isHost && room && room.setlist_id) {
        syncLinkedSetlist(null, { silent: true });
      }
    }

    function resolveLinkedSetlistSongs(room) {
      if (!room || !room.setlist_id) return null;
      var sid = String(room.setlist_id);
      if (sid === 'book:all') {
        var book = getSongbook() || [];
        return book.length ? book : null;
      }
      var rawPlId = sid.startsWith('pl:') ? sid.slice(3) : sid;
      var lists = getSetlists() || [];
      var found = lists.find(function (p) { return p && (String(p.id) === rawPlId || ('pl:' + p.id) === sid); });
      return found && Array.isArray(found.songs) ? found.songs : null;
    }

    async function syncLinkedSetlist(changedPlId, opts) {
      var silent = Boolean(opts && opts.silent);
      if (!activeRoom) {
        if (rootEl && !silent) render();
        return false;
      }
      if (!isHost || !activeRoom.setlist_id) return false;
      if (silent && roomSetlistCustomized) return false;
      var sid = String(activeRoom.setlist_id);
      if (changedPlId) {
        var rawTarget = sid.startsWith('pl:') ? sid.slice(3) : sid;
        if (String(changedPlId) !== rawTarget && ('pl:' + changedPlId) !== sid) {
          return false;
        }
      }
      var latestSongs = resolveLinkedSetlistSongs(activeRoom);
      if (!latestSongs || !latestSongs.length) return false;

      var prevSongs = getSnapshotSongs();
      var prevSig = prevSongs.map(function (s) { return (s.id || '') + ':' + (s.targetKey || '') + ':' + (s.shift || 0); }).join('|');
      var nextSig = latestSongs.map(function (s) { return (s.id || '') + ':' + (s.targetKey || '') + ':' + (s.shift || 0); }).join('|');
      if (prevSig === nextSig) return false;

      var curSongId = activeRoom.current_song_id || (prevSongs[activeRoom.current_song_index || 0] && prevSongs[activeRoom.current_song_index || 0].id) || null;
      var syncedSnapshot = await service.broadcastRoomSetlist(activeRoom, latestSongs);
      var finalSnap = syncedSnapshot && syncedSnapshot.length ? syncedSnapshot : latestSongs;
      activeRoom.setlist_snapshot = finalSnap;

      var nextIdx = curSongId
        ? finalSnap.findIndex(function (s) { return s && s.id === curSongId; })
        : (activeRoom.current_song_index || 0);
      if (nextIdx < 0 || nextIdx >= finalSnap.length) {
        nextIdx = Math.max(0, Math.min(finalSnap.length - 1, activeRoom.current_song_index || 0));
      }
      activeRoom.current_song_index = nextIdx;
      activeRoom.current_song_id = finalSnap[nextIdx] ? finalSnap[nextIdx].id : null;
      localSongIndex = nextIdx;
      render();

      await service.broadcastRoomState(activeRoom, {
        current_song_index: nextIdx,
        current_song_id: activeRoom.current_song_id,
        current_key_shift: activeRoom.current_key_shift || 0,
        source: 'setlist_refresh'
      });

      if (!silent) {
        onToast('🔄 อัปเดตเพลย์ลิสต์ล่าสุดเข้าห้อง Live แล้ว (' + finalSnap.length + ' เพลง) ✔');
      }
      return true;
    }

    async function hostAddSongToRoom(song) {
      if (!activeRoom || !isHost || !song) return;
      var currentSongs = getSnapshotSongs().slice();
      if (currentSongs.some(function (s) { return s.id === song.id; })) {
        onToast('เพลง "' + song.title + '" อยู่ในเซ็ตของห้องนี้แล้ว');
        return;
      }
      roomSetlistCustomized = true;
      currentSongs.push(song);
      var syncedSnapshot = await service.broadcastRoomSetlist(activeRoom, currentSongs);
      activeRoom.setlist_snapshot = syncedSnapshot && syncedSnapshot.length ? syncedSnapshot : currentSongs;
      onToast('➕ เพิ่ม "' + song.title + '" เข้าเซ็ตห้องและซิงก์ทั้งวงแล้ว ✔');
      render();
    }

    async function leaveRoom(opts) {
      var silent = Boolean(opts && opts.silent);
      service.unsubscribe();
      activeRoom = null;
      isHost = false;
      localOverride = false;
      stageWide = false;
      setlistBulkMode = false;
      setlistReorderMode = false;
      setlistSearchQuery = '';
      floatSearchQuery = '';
      roomSetlistCustomized = false;
      setlistSelectedIndices.clear();
      autoRecoveryAttempts.clear();
      lastScrolledSongIdx = -1;
      onlineMembers = [];
      if (onUpdateLightboxImage) {
        try { onUpdateLightboxImage('', { close: true }); } catch (_) {}
      }
      if (!silent) {
        await refreshLobbyData();
      } else if (rootEl) {
        render();
      }
    }

    function syncLightboxToSong(target, targetIndex) {
      if (!onUpdateLightboxImage || !target) return;
      if (displayMode === 'text') {
        onUpdateLightboxImage('', { close: true });
        return;
      }
      var songs = getSnapshotSongs();
      var idx = typeof targetIndex === 'number' ? targetIndex : getDisplayedIndex();
      var syncMeta = { songs: songs, currentIndex: idx };

      var firstImg = '';
      if (Array.isArray(target.images) && target.images.length) firstImg = target.images[0];
      else if (target._ctSongId) firstImg = 'https://chordtabs.in.th/img/nm/' + String(target._ctSongId) + '.png';
      if (!firstImg && target.src) {
        var urlM = String(target.src).match(/chordtabs\.in\.th\/(\d+)/i);
        if (urlM) firstImg = 'https://chordtabs.in.th/img/nm/' + urlM[1] + '.png';
      }
      if (!firstImg) {
        var book = getSongbook() || [];
        var m = book.find(function (b) { return b && ((target.id && b.id === target.id) || (target.title && b.title === target.title)); });
        if (m && Array.isArray(m.images) && m.images.length) firstImg = m.images[0];
      }

      if (!firstImg) {
        if (!onRefetchSongImage) {
          onUpdateLightboxImage('', { close: true });
          return;
        }
        onUpdateLightboxImage('', syncMeta);
        onRefetchSongImage(target).then(function (loaded) {
          if (loaded && Array.isArray(loaded.images) && loaded.images.length) {
            target.images = loaded.images.slice();
            if (activeRoom && getDisplayedIndex() === idx && displayMode !== 'text') {
              onUpdateLightboxImage(loaded.images[0], { songs: getSnapshotSongs(), currentIndex: idx });
            }
          } else if (activeRoom && getDisplayedIndex() === idx) {
            onUpdateLightboxImage('', { close: true });
          }
        }).catch(function () {
          if (activeRoom && getDisplayedIndex() === idx) {
            onUpdateLightboxImage('', { close: true });
          }
        });
        return;
      }

      if (/^(?:data:|blob:)/i.test(firstImg)) {
        onUpdateLightboxImage(firstImg, syncMeta);
        return;
      }
      if (resolveImageUrl) {
        resolveImageUrl(firstImg).then(function (u) {
          if (!activeRoom || getDisplayedIndex() !== idx || displayMode === 'text') return;
          if (u) {
            onUpdateLightboxImage(u, syncMeta);
          } else {
            var ctMatch = String(firstImg).match(/^ct-img-(\d+)$/i);
            if (ctMatch) {
              onUpdateLightboxImage('https://chordtabs.in.th/img/nm/' + ctMatch[1] + '.png', syncMeta);
              return;
            }
            if (/^https?:\/\//i.test(firstImg)) {
              onUpdateLightboxImage(firstImg, syncMeta);
            } else if (onRefetchSongImage) {
              onRefetchSongImage(target).then(function (loaded) {
                if (loaded && Array.isArray(loaded.images) && loaded.images.length && activeRoom && getDisplayedIndex() === idx && displayMode !== 'text') {
                  target.images = loaded.images.slice();
                  onUpdateLightboxImage(loaded.images[0], { songs: getSnapshotSongs(), currentIndex: idx });
                }
              }).catch(function () {});
            }
          }
        }).catch(function () {
          if (!activeRoom || getDisplayedIndex() !== idx || displayMode === 'text') return;
          if (/^https?:\/\//i.test(firstImg)) onUpdateLightboxImage(firstImg, syncMeta);
        });
        return;
      }
      var ctFallback = String(firstImg).match(/^ct-img-(\d+)$/i);
      if (ctFallback) {
        onUpdateLightboxImage('https://chordtabs.in.th/img/nm/' + ctFallback[1] + '.png', syncMeta);
      } else if (/^https?:\/\//i.test(firstImg)) {
        onUpdateLightboxImage(firstImg, syncMeta);
      }
    }

    async function hostSelectSong(index, opts) {
      if (!activeRoom) return;
      var songs = getSnapshotSongs();
      if (index < 0 || index >= songs.length) return;
      var target = songs[index];
      var nextShift = typeof target.shift === 'number' && !isNaN(target.shift) ? normShift(target.shift) : 0;

      if (!isHost) {
        if (!localOverride && opts && opts.allowMemberLocal) {
          localOverride = true;
          onToast('🔓 สลับดูเพลงอิสระเฉพาะหน้าจอคุณ (ไม่กระทบวง)');
        } else if (!localOverride) {
          onToast('🔒 โหมดซิงก์ตาม Host — เปิด "ดูอิสระเฉพาะเครื่องนี้" หากต้องการเลื่อนเอง');
          return;
        }
        localSongIndex = index;
        localKeyShift = nextShift;
        render();
        syncLightboxToSong(target, index);
        return;
      }

      activeRoom.current_song_index = index;
      activeRoom.current_song_id = target.id;
      activeRoom.current_key_shift = nextShift;
      localSongIndex = index;
      localKeyShift = nextShift;
      render();
      syncLightboxToSong(target, index);

      await service.broadcastRoomState(activeRoom, {
        current_song_index: index,
        current_song_id: target.id,
        current_key_shift: nextShift,
        source: (opts && opts.source) || 'ui'
      });

      if (opts && opts.source === 'midi') {
        onToast('🎹 MIDI (Host) → ' + target.title + ' (ซิงก์ทั้งห้องแล้ว)');
      }
    }

    async function hostStepSong(delta, opts) {
      if (!activeRoom) return false;
      var songs = getSnapshotSongs();
      if (!songs.length) return false;

      if (!isHost && !localOverride) {
        onToast('🔒 โหมดซิงก์ตาม Host — เฉพาะ Host ที่ใช้ Footswitch เปลี่ยนเพลงทั้งห้องได้');
        return true;
      }

      var curIdx = getDisplayedIndex();
      var nextIdx = curIdx + delta;
      if (nextIdx < 0 || nextIdx >= songs.length) {
        onToast(delta > 0 ? '🎹 ถึงเพลงสุดท้ายของเซ็ตในห้องแล้ว' : '🎹 อยู่ที่เพลงแรกของเซ็ตในห้องแล้ว');
        return true;
      }

      await hostSelectSong(nextIdx, opts);
      return true;
    }

    async function hostChangeKeyShift(newShift) {
      if (!activeRoom) return;
      var clamped = normShift(newShift);

      if (!isHost) {
        if (!localOverride) {
          onToast('🔒 โหมดซิงก์ตาม Host — เปิด "ดูอิสระเฉพาะเครื่องนี้" เพื่อทดคีย์เฉพาะหน้าจอคุณ');
          return;
        }
        localKeyShift = clamped;
        render();
        return;
      }

      var songs = getSnapshotSongs();
      var curIdx = activeRoom.current_song_index || 0;
      activeRoom.current_key_shift = clamped;
      localKeyShift = clamped;
      render();

      await service.broadcastRoomState(activeRoom, {
        current_song_index: curIdx,
        current_song_id: songs[curIdx] ? songs[curIdx].id : null,
        current_key_shift: clamped,
        source: 'key'
      });
    }

    function mergePreservingLocalMedia(prevSongs, nextSongs) {
      if (!Array.isArray(nextSongs)) return [];
      var prevMap = new Map();
      (prevSongs || []).forEach(function (p) {
        if (p && p.id) prevMap.set(p.id, p);
      });
      return nextSongs.map(function (s) {
        if (!s || !s.id) return s;
        var prev = prevMap.get(s.id);
        if (!prev) return s;
        var nextHasImgs = Array.isArray(s.images) && s.images.length > 0;
        var prevHasImgs = Array.isArray(prev.images) && prev.images.length > 0;
        if (!nextHasImgs && prevHasImgs) {
          return Object.assign({}, s, {
            images: prev.images.slice(),
            _ctSongId: s._ctSongId || prev._ctSongId || null,
            src: s.src || prev.src || ''
          });
        }
        return s;
      });
    }

    function buildSetlistSig(songs) {
      return (songs || []).map(function (s) {
        if (!s) return '';
        return [
          s.id || '',
          s.targetKey || '',
          s.shift || 0,
          s.chordpro_content ? s.chordpro_content.length : 0,
          Array.isArray(s.images) ? s.images.join(',') : ''
        ].join(':');
      }).join('|');
    }

    async function manualForceSync(silent) {
      if (!activeRoom || !service || typeof service.forceResyncRoom !== 'function') return false;
      localOverride = false;
      var latest = await service.forceResyncRoom(activeRoom);
      if (!activeRoom) return false;
      if (latest) {
        if (latest.is_active === false) {
          onToast('ห้อง Live Room ถูกปิดโดย Host แล้ว');
          await leaveRoom();
          return false;
        }
        if (Array.isArray(latest.setlist_snapshot) && latest.setlist_snapshot.length) {
          activeRoom.setlist_snapshot = mergePreservingLocalMedia(getSnapshotSongs(), latest.setlist_snapshot);
        }
        var songs = getSnapshotSongs();
        var nextIdx = Math.max(0, Math.min(songs.length - 1, Number(latest.current_song_index) || 0));
        if (latest.current_song_id && songs.length) {
          var idIdx = songs.findIndex(function (s) { return s && s.id === latest.current_song_id; });
          if (idIdx >= 0) nextIdx = idIdx;
        }
        var nextShift = normShift(latest.current_key_shift || 0);
        if (latest.display_mode === 'text' || latest.display_mode === 'image') {
          activeRoom.display_mode = latest.display_mode;
          displayMode = latest.display_mode;
        }
        activeRoom.current_song_index = nextIdx;
        activeRoom.current_song_id = latest.current_song_id || (songs[nextIdx] && songs[nextIdx].id) || null;
        activeRoom.current_key_shift = nextShift;
        localSongIndex = nextIdx;
        localKeyShift = nextShift;
        render();
        if (songs[nextIdx]) syncLightboxToSong(songs[nextIdx], nextIdx);
        if (!silent) {
          onToast('⚡ ซิงก์เพลงและคีย์ล่าสุดจาก Host เรียบร้อยแล้ว ✔');
        }
        return true;
      }
      if (!silent) {
        onToast('ส่งคำขอซิงก์ไปยัง Host แล้ว กำลังรอสัญญาณตอบกลับ…');
      }
      return false;
    }

    function renderOnlineBar() {
      if (!rootEl) return;
      var bar = rootEl.querySelector('#lrOnlineBar');
      if (!bar) return;
      var statusBadge = '';
      if (connectionStatus === 'offline') {
        statusBadge = '<span class="badge" style="background:rgba(239,68,68,0.18);color:#f87171;border:1px solid rgba(239,68,68,0.4)">🔴 ออฟไลน์ — รอสัญญาณเน็ต</span>';
      } else if (connectionStatus === 'reconnecting' || connectionStatus === 'connecting') {
        statusBadge = '<span class="badge" style="background:rgba(245,158,11,0.18);color:#fbbf24;border:1px solid rgba(245,158,11,0.4)">🟡 กำลังต่อสัญญาณซิงก์อัตโนมัติ…</span>';
      } else {
        statusBadge = '<span class="badge" style="background:rgba(16,185,129,0.16);color:#34d399;border:1px solid rgba(16,185,129,0.35)">🟢 ซิงก์เรียลไทม์ปกติ</span>';
      }

      var chips = onlineMembers.map(function (m) {
        return '<span class="lr-online-chip">' +
          '<span class="lr-dot"></span>' +
          (m.role === 'host' ? '👑 ' : '🎸 ') + esc(m.username || 'สมาชิก') +
        '</span>';
      }).join('');

      var syncActionHtml = isHost
        ? '<button type="button" class="small ghost" id="lrHostPushSyncBtn" title="ส่งสัญญาณซิงก์เพลง คีย์ และเซ็ตปัจจุบันให้เพื่อนทั้งวงซ้ำทันที">📡 ส่งซิงก์ซ้ำให้ทั้งวง</button>'
        : '<button type="button" class="small primary" id="lrForceSyncBtn" title="ดึงเพลง คีย์ และเซ็ตล่าสุดจาก Host ทันทีโดยไม่ต้องกดออกจากห้อง">⚡ ซิงก์ทันที</button>';

      bar.style.display = 'flex';
      bar.style.justifyContent = 'space-between';
      bar.style.alignItems = 'center';
      bar.style.flexWrap = 'wrap';
      bar.style.gap = '8px';
      bar.innerHTML =
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
          statusBadge +
          '<strong>ออนไลน์ (' + onlineMembers.length + '):</strong> ' +
          (chips || '<span class="fr-user-sub">กำลังเชื่อมต่อ...</span>') +
        '</div>' +
        '<div class="fr-actions">' + syncActionHtml + '</div>';

      var forceBtn = bar.querySelector('#lrForceSyncBtn');
      if (forceBtn) {
        forceBtn.onclick = async function () {
          forceBtn.disabled = true;
          forceBtn.textContent = '⏳ กำลังซิงก์…';
          try {
            await manualForceSync(false);
          } finally {
            if (forceBtn.isConnected) {
              forceBtn.disabled = false;
              forceBtn.textContent = '⚡ ซิงก์ทันที';
            }
          }
        };
      }

      var hostPushBtn = bar.querySelector('#lrHostPushSyncBtn');
      if (hostPushBtn) {
        hostPushBtn.onclick = async function () {
          if (!activeRoom || !isHost) return;
          hostPushBtn.disabled = true;
          try {
            var songs = getSnapshotSongs();
            var idx = activeRoom.current_song_index || 0;
            if (songs.length) {
              await service.broadcastRoomSetlist(activeRoom, songs);
            }
            await service.broadcastRoomState(activeRoom, {
              current_song_index: idx,
              current_song_id: songs[idx] ? songs[idx].id : null,
              current_key_shift: activeRoom.current_key_shift || 0,
              display_mode: displayMode || activeRoom.display_mode || 'image',
              source: 'host_manual_push'
            });
            onToast('📡 ส่งสัญญาณซิงก์เพลง คีย์ และเซ็ตให้เพื่อนทุกคนในห้องแล้ว ✔');
          } finally {
            if (hostPushBtn.isConnected) hostPushBtn.disabled = false;
          }
        };
      }
    }

    function buildSetlistOptions() {
      var playlists = getSetlists() || [];
      var songbook = getSongbook() || [];
      var opts = [];
      playlists.forEach(function (pl) {
        var resolved = Array.isArray(pl.songs) ? pl.songs : [];
        if (!resolved.length) return;
        opts.push({
          id: 'pl:' + pl.id,
          label: '🎼 เซ็ต: ' + pl.name + ' (' + resolved.length + ' เพลง)',
          songs: resolved
        });
      });
      if (songbook.length) {
        opts.push({
          id: 'book:all',
          label: '📚 คลังเพลงทั้งหมดของฉัน (' + songbook.length + ' เพลง)',
          songs: songbook
        });
      }
      return opts;
    }

    function renderLobby() {
      var setlistOpts = buildSetlistOptions();

      var html = '<div class="lr-shell">' +
        '<div class="lr-header">' +
          '<h2 class="lr-title">🎤 ห้องซิงก์คอร์ดเรียลไทม์ (Live Room)</h2>' +
          '<button type="button" class="small ghost" id="lrRefreshBtn">🔄 รีเฟรช</button>' +
        '</div>' +
        '<div class="lr-grid-2">' +
          // Card 1: Create Room
          '<div class="lr-card">' +
            '<h3 class="fr-sec-title">🚀 สร้างห้องใหม่ (เป็น Host)</h3>' +
            '<form id="lrCreateForm" style="display:flex;flex-direction:column;gap:10px">' +
              '<div>' +
                '<label class="lr-label" for="lrRoomName">ชื่อห้อง / งานเล่นสด</label>' +
                '<input id="lrRoomName" class="lr-input" type="text" placeholder="เช่น คืนวันศุกร์ รอบ 21:00" value="Live Session คืนนี้" required>' +
              '</div>' +
              '<div>' +
                '<label class="lr-label" for="lrSetlistSelect">เลือก Setlist ที่จะเล่น</label>' +
                '<select id="lrSetlistSelect" class="lr-select">' +
                  (setlistOpts.length
                    ? setlistOpts.map(function (o) {
                        return '<option value="' + esc(o.id) + '">' + esc(o.label) + '</option>';
                      }).join('')
                    : '<option value="">ยังไม่มีเซ็ตเพลงหรือเพลงในคลัง</option>') +
                '</select>' +
              '</div>' +
              '<div>' +
                '<label class="lr-label" for="lrDisplayModeSelect">รูปแบบการแสดงคอร์ดในห้อง (Host กำหนดได้)</label>' +
                '<select id="lrDisplayModeSelect" class="lr-select">' +
                  '<option value="image" selected>🖼️ ดึงภาพมาแสดงทั้งหมด (แนะนำ — คมชัด 100%)</option>' +
                  '<option value="text">📝 แสดงรูปแบบ Text (ใช้ข้อความคอร์ดที่มีอยู่)</option>' +
                '</select>' +
              '</div>' +
              '<div>' +
                '<label class="lr-label">🎸 ดึงเข้ามาทั้งกรุ๊ปวง (1 คลิก)</label>' +
                (bandGroups.length
                  ? '<div class="lr-band-quick-list">' + bandGroups.map(function (g) {
                      var sel = preselectedGroupId === g.id ? ' selected' : '';
                      return '<button type="button" class="lr-band-btn' + sel + '" data-lr-pick-group="' + esc(g.id) + '">🎸 ' + esc(g.name) + ' (' + g.members.length + ' คน)</button>';
                    }).join('') + '</div>'
                  : '<div class="fr-user-sub">ยังไม่มีกรุ๊ปวง — สร้างได้ในหน้า "👥 เพื่อน/วง"</div>') +
              '</div>' +
              '<div>' +
                '<label class="lr-label">👥 หรือเชิญเพื่อนรายคน (' + selectedFriendIds.size + ' คนที่เลือก)</label>' +
                (friends.length
                  ? '<div class="lr-friend-checks">' + friends.map(function (f) {
                      var checked = selectedFriendIds.has(f.id) ? ' checked' : '';
                      return '<label class="lr-check-pill">' +
                        '<input type="checkbox" data-lr-friend-cb="' + esc(f.id) + '"' + checked + '>' +
                        '<span>' + esc(f.username || f.email) + '</span>' +
                      '</label>';
                    }).join('') + '</div>'
                  : '<div class="fr-user-sub">ยังไม่มีรายชื่อเพื่อน (สร้างห้องแล้วแชร์โค้ด 6 หลักให้เพื่อนเข้าได้ทันที)</div>') +
              '</div>' +
              '<button type="submit" id="lrCreateSubmitBtn" class="primary" style="margin-top:4px">🎤 สร้างห้อง &amp; เริ่มเล่นสด</button>' +
            '</form>' +
          '</div>' +

          // Card 2: Join Room + Active Rooms
          '<div class="lr-card">' +
            '<h3 class="fr-sec-title">🔗 เข้าร่วมห้องด้วยโค้ด</h3>' +
            '<form id="lrJoinForm" style="display:flex;gap:8px;flex-wrap:wrap">' +
              '<input id="lrJoinCodeInput" class="lr-input" style="flex:1;min-width:160px;text-transform:uppercase" placeholder="กรอกโค้ดห้อง 6 หลัก เช่น A7K9P2" maxlength="16">' +
              '<button type="submit" id="lrJoinSubmitBtn" class="small primary">เข้าร่วมห้อง</button>' +
            '</form>' +
            '<h3 class="fr-sec-title" style="margin-top:8px">📡 ห้องที่เปิดอยู่ / คำเชิญของคุณ (' + myRooms.length + ')</h3>' +
            (myRooms.length
              ? '<div class="fr-list">' + myRooms.map(function (r) {
                  var count = Array.isArray(r.setlist_snapshot) ? r.setlist_snapshot.length : 0;
                  return '<div class="lr-room-item">' +
                    '<div>' +
                      '<div><strong>' + esc(r.name) + '</strong> <span class="lr-code-badge">' + esc(r.room_code) + '</span></div>' +
                      '<div class="fr-user-sub">' + count + ' เพลงในเซ็ต</div>' +
                    '</div>' +
                    '<div class="fr-actions">' +
                      '<button type="button" class="small primary" data-lr-join-id="' + esc(r.id) + '">▶ เข้าห้อง</button>' +
                      (!service.useCloud()
                        ? '<button type="button" class="small ghost" data-lr-join-member="' + esc(r.id) + '" title="เข้าห้องนี้ในฐานะสมาชิกเพื่อทดสอบซิงก์">🎸 เข้าแบบสมาชิก</button>'
                        : '') +
                    '</div>' +
                  '</div>';
                }).join('') + '</div>'
              : '<div class="lr-empty">ยังไม่มีห้องที่เปิดอยู่ สร้างห้องใหม่ฝั่งซ้ายได้เลย</div>') +
          '</div>' +
        '</div>' +
      '</div>';

      rootEl.innerHTML = html;
      bindLobbyEvents(setlistOpts);
    }

    function bindLobbyEvents(setlistOpts) {
      var refreshBtn = rootEl.querySelector('#lrRefreshBtn');
      if (refreshBtn) refreshBtn.onclick = function () { refreshLobbyData(); };

      rootEl.querySelectorAll('[data-lr-pick-group]').forEach(function (btn) {
        btn.onclick = function () {
          applyBandGroupSelection(btn.dataset.lrPickGroup, false);
          render();
        };
      });

      rootEl.querySelectorAll('[data-lr-friend-cb]').forEach(function (cb) {
        cb.onchange = function () {
          var uid = cb.dataset.lrFriendCb;
          if (cb.checked) selectedFriendIds.add(uid);
          else selectedFriendIds.delete(uid);
          render();
        };
      });

      var createForm = rootEl.querySelector('#lrCreateForm');
      if (createForm) {
        createForm.onsubmit = async function (e) {
          e.preventDefault();
          var nameEl = rootEl.querySelector('#lrRoomName');
          var selEl = rootEl.querySelector('#lrSetlistSelect');
          var modeEl = rootEl.querySelector('#lrDisplayModeSelect');
          var chosenId = selEl ? selEl.value : '';
          var chosenMode = (modeEl && modeEl.value === 'text') ? 'text' : 'image';
          var chosen = setlistOpts.find(function (o) { return o.id === chosenId; });
          if (!chosen || !chosen.songs || !chosen.songs.length) {
            onToast('กรุณาเพิ่มเพลงลงคลังหรือเซ็ตลิสต์ก่อนสร้างห้อง', true);
            return;
          }
          var submitBtn = rootEl.querySelector('#lrCreateSubmitBtn');
          var origBtnText = submitBtn ? submitBtn.textContent : '';
          if (submitBtn) submitBtn.disabled = true;
          try {
            var preparedSongs = chosen.songs;
            if (onPrepareSetlistImages) {
              if (submitBtn) submitBtn.textContent = '⏳ กำลังรีเช็คและซิงก์ภาพ (' + chosen.songs.length + ' เพลง)…';
              preparedSongs = await onPrepareSetlistImages(chosen.songs, function (done, total) {
                if (submitBtn && submitBtn.isConnected) {
                  submitBtn.textContent = '⏳ รีเช็คและซิงก์ภาพ (' + done + '/' + total + ')…';
                }
              });
            }
            if (submitBtn && submitBtn.isConnected) submitBtn.textContent = '🚀 กำลังสร้างห้อง Live…';
            var res = await service.createRoom({
              name: nameEl ? nameEl.value.trim() : 'Live Session',
              setlistId: chosenId,
              bandGroupId: preselectedGroupId,
              displayMode: chosenMode,
              songs: preparedSongs,
              invitedUserIds: Array.from(selectedFriendIds)
            });
            onToast('สร้างห้อง "' + res.room.name + '" สำเร็จ! โค้ด: ' + res.room.room_code);
            enterRoom(res.room, { forceRole: 'host' });
          } catch (err) {
            onToast('สร้างห้องไม่สำเร็จ: ' + (err.message || err), true);
            if (submitBtn && submitBtn.isConnected) {
              submitBtn.disabled = false;
              submitBtn.textContent = origBtnText || '🎤 สร้างห้อง & เริ่มเล่นสด';
            }
          }
        };
      }

      var joinForm = rootEl.querySelector('#lrJoinForm');
      if (joinForm) {
        joinForm.onsubmit = async function (e) {
          e.preventDefault();
          var inp = rootEl.querySelector('#lrJoinCodeInput');
          var code = inp ? inp.value.trim() : '';
          if (!code) return;
          try {
            var res = await service.joinRoomByCode(code);
            onToast('เข้าห้อง "' + res.room.name + '" แล้ว 🎸');
            enterRoom(res.room, { forceRole: res.room.host_id === service.getMe().id && service.useCloud() ? 'host' : 'member' });
          } catch (err) {
            onToast(err.message || 'ไม่พบห้องนี้', true);
          }
        };
      }

      rootEl.querySelectorAll('[data-lr-join-id]').forEach(function (btn) {
        btn.onclick = function () {
          var room = myRooms.find(function (r) { return r.id === btn.dataset.lrJoinId; });
          if (room) enterRoom(room);
        };
      });

      rootEl.querySelectorAll('[data-lr-join-member]').forEach(function (btn) {
        btn.onclick = function () {
          var room = myRooms.find(function (r) { return r.id === btn.dataset.lrJoinMember; });
          if (room) enterRoom(room, { forceRole: 'member', displayName: 'สมาชิกวง (Tab)' });
        };
      });
    }

    function renderActiveRoom() {
      var songs = getSnapshotSongs();
      var curIdx = getDisplayedIndex();
      var curShift = getDisplayedShift();
      var curSong = songs[curIdx] || null;
      var Viewer = root.MellowChordTextViewer || null;

      var origKey = (curSong && (curSong.original_key || (curSong.parsedChordSheet && (curSong.parsedChordSheet.original_key || curSong.parsedChordSheet.originalKey)) || curSong.key)) || 'C';
      var playKey = curSong
        ? (Viewer ? Viewer.getTransposedKey(origKey, curShift, accidentalMode) : transposeChord(origKey, curShift))
        : '-';

      var chordProSource = '';
      var validImgs = [];
      if (curSong) {
        chordProSource =
          curSong.chordpro_content ||
          (curSong.parsedChordSheet && (curSong.parsedChordSheet.chordpro_content || curSong.parsedChordSheet.chordPro)) ||
          (curSong.parsedChordSheet && curSong.parsedChordSheet.monospaceText) ||
          curSong.text ||
          '';
        var rawImgs = [];
        function collectImgsFrom(srcObj) {
          if (!srcObj) return;
          if (Array.isArray(srcObj.images)) {
            srcObj.images.forEach(function (u) {
              if (typeof u === 'string' && u.trim()) rawImgs.push(u.trim());
            });
          }
          if (!rawImgs.length && Array.isArray(srcObj.imgUrls)) {
            srcObj.imgUrls.forEach(function (u) {
              if (typeof u === 'string' && u.trim()) rawImgs.push(u.trim());
            });
          }
          if (!rawImgs.length && srcObj.imageUrl && typeof srcObj.imageUrl === 'string') {
            rawImgs.push(srcObj.imageUrl.trim());
          }
          if (!rawImgs.length && srcObj._ctSongId) {
            rawImgs.push('https://chordtabs.in.th/img/nm/' + String(srcObj._ctSongId) + '.png');
          }
          if (!rawImgs.length) {
            var srcJoined = [srcObj.src, srcObj.url, srcObj.sourceUrl].filter(Boolean).join(' ');
            var ctUrlMatch = srcJoined.match(/chordtabs\.in\.th\/(\d+)/i) || srcJoined.match(/[?&]song_id=(\d+)/i);
            if (ctUrlMatch) {
              rawImgs.push('https://chordtabs.in.th/img/nm/' + ctUrlMatch[1] + '.png');
            }
          }
        }
        collectImgsFrom(curSong);
        if (!rawImgs.length) {
          var book = getSongbook() || [];
          var localMatch = book.find(function (b) {
            return b && ((curSong.id && b.id === curSong.id) || (curSong.title && b.title === curSong.title));
          });
          if (localMatch) collectImgsFrom(localMatch);
        }

        var seenImg = new Set();
        validImgs = rawImgs
          .filter(function (u) {
            if (!u || seenImg.has(u)) return false;
            seenImg.add(u);
            return true;
          });
      }

      var hasImages = validImgs.length > 0;
      var hasText = !!(chordProSource && chordProSource.trim());
      var showImageNow = displayMode === 'image';

      var sheetHtml = '';
      if (curSong) {
        if (showImageNow) {
          if (hasImages) {
            sheetHtml = '<div class="lr-chord-gallery" id="lrChordGallery">' +
              validImgs.map(function (imgEntry, i) {
                var isInline = /^(?:data:|blob:)/i.test(imgEntry);
                if (isInline || (!resolveImageUrl && /^https?:\/\//i.test(imgEntry))) {
                  return '<img class="lr-chord-img" data-lr-img-idx="' + i + '" src="' + esc(imgEntry) + '" referrerpolicy="no-referrer" alt="' + esc(curSong.title) + '" title="แตะเพื่อขยายดูเต็มจอ">';
                }
                return '<img class="lr-chord-img" data-lr-img-idx="' + i + '" data-lr-img-key="' + esc(imgEntry) + '" referrerpolicy="no-referrer" alt="' + esc(curSong.title) + ' (กำลังโหลดรูปภาพ...)" title="แตะเพื่อขยายดูเต็มจอ">';
              }).join('') +
            '</div>';
          } else {
            var recKey = getRecoveryKey(activeRoom && activeRoom.id, curSong, curIdx);
            var exhausted = (autoRecoveryAttempts.get(recKey) || 0) >= 5 && !autoRecoveryInFlight.has(recKey);
            sheetHtml = '<div class="lr-empty" id="lrAutoRecoverBox" data-lr-autorecover="' + (exhausted ? '0' : '1') + '">' +
              '<div id="lrAutoRecoverMsg" style="margin-bottom:10px">' +
                (exhausted ? 'ยังไม่พบรูปภาพคอร์ดสำหรับเพลงนี้' : '⏳ กำลังค้นหาและดาวน์โหลดรูปภาพคอร์ดอัตโนมัติ…') +
              '</div>' +
              '<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">' +
                (onRefetchSongImage ? '<button type="button" class="small primary" id="lrRefetchImgBtn">🔄 ดึงภาพใหม่อีกครั้ง</button>' : '') +
                (hasText ? '<button type="button" class="small ghost" id="lrFallbackTextBtn">📝 เปิดดูแบบ Text ชั่วคราว</button>' : '') +
              '</div>' +
            '</div>';
          }
        } else if (hasText) {
          var renderedBody = Viewer
            ? Viewer.renderChordProToHtml(chordProSource, {
                semitones: curShift,
                originalKey: origKey,
                accidentalMode: accidentalMode,
                card: false
              })
            : (renderChordHtml ? renderChordHtml(chordProSource, curShift) : esc(transposeText(chordProSource, curShift)));
          sheetHtml = '<div class="lr-chord-sheet" id="lrChordSheet">' + renderedBody + '</div>';
        } else if (hasImages) {
          sheetHtml = '<div class="lr-empty">' +
            '<div style="margin-bottom:10px">เพลงนี้มีเฉพาะรูปภาพ (ยังไม่มีคอร์ดแบบ Text)</div>' +
            '<button type="button" class="small primary" id="lrFallbackImgBtn">🖼️ เปิดดูรูปภาพทั้งหมด (' + validImgs.length + ' หน้า)</button>' +
          '</div>';
        } else {
          sheetHtml = '<div class="lr-empty">เพลงนี้ยังไม่มีรูปภาพหรือเนื้อคอร์ด</div>';
        }
      }

      var roleBadge = isHost
        ? '<span class="lr-role-badge host">👑 Host (ควบคุมทั้งห้อง)</span>'
        : '<span class="lr-role-badge member">🎸 สมาชิก' + (localOverride ? ' (ดูอิสระ)' : ' (ซิงก์ตาม Host)') + '</span>';

      var canControl = isHost || localOverride;

      var canSwitchMode = isHost || localOverride || (hasImages && hasText);
      var modeSwitchHtml = canSwitchMode
        ? '<div class="lr-mode-switch" role="tablist" aria-label="สลับโหมดแสดงคอร์ด">' +
            '<button type="button" class="small' + (displayMode === 'image' ? ' primary' : ' ghost') + '" id="lrModeImageBtn" title="' + (isHost ? 'ซิงก์ให้ทั้งห้องแสดงรูปภาพทั้งหมด' : 'แสดงรูปภาพทั้งหมด') + '">🖼️ รูปภาพทั้งหมด</button>' +
            '<button type="button" class="small' + (displayMode === 'text' ? ' primary' : ' ghost') + '" id="lrModeTextBtn" title="' + (isHost ? 'ซิงก์ให้ทั้งห้องแสดงรูปแบบ Text' : 'แสดงรูปแบบ Text') + '">📝 รูปแบบ Text</button>' +
          '</div>'
        : '';

      var floatMatchCount = floatSearchQuery.trim()
        ? songs.reduce(function (acc, s, i) { return acc + (matchesSongQuery(s, i, floatSearchQuery) ? 1 : 0); }, 0)
        : songs.length;

      var floatingSetlistHtml = stageWide
        ? '<aside class="lr-floating-setlist' + (floatingCollapsed ? ' is-collapsed' : '') + '" aria-label="คิวเพลงแบบโปร่งแสง">' +
            '<div class="lr-floating-setlist-head">' +
              '<span id="lrFloatHeadTitle">🎼 คิวเพลง (' + (floatSearchQuery.trim() ? ('พบ ' + floatMatchCount + '/' + songs.length) : ((curIdx + 1) + '/' + songs.length)) + ')</span>' +
              '<button type="button" class="small ghost" id="lrFloatToggleBtn" style="padding:2px 6px;min-height:24px;font-size:0.72rem">' + (floatingCollapsed ? '▴ คิวเพลง' : '▾ ซ่อน') + '</button>' +
            '</div>' +
            '<div class="lr-list-search lr-floating-search">' +
              '<span class="lr-list-search-icon" aria-hidden="true">🔍</span>' +
              '<input type="search" id="lrFloatSearchInput" class="lr-list-search-input" placeholder="ค้นหาเพลงในคิว..." value="' + esc(floatSearchQuery) + '" autocomplete="off" autocapitalize="none" aria-label="ค้นหาเพลงในคิว">' +
              '<button type="button" id="lrFloatSearchClear" class="lr-list-search-clear"' + (floatSearchQuery ? '' : ' hidden') + ' aria-label="ล้างคำค้นหา">✕</button>' +
            '</div>' +
            '<div class="lr-floating-setlist-list" id="lrFloatSetlistList">' +
              renderFloatingSetlistItemsHtml(songs, curIdx, floatSearchQuery) +
            '</div>' +
          '</aside>'
        : '';

      var html = '<div class="lr-shell' + (stageWide ? ' is-fullscreen-stage' : '') + '">' +
        '<div class="lr-stage-top">' +
          '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<h2 class="lr-title" style="font-size:1.12rem">🎤 ' + esc(activeRoom.name) + '</h2>' +
            '<span class="lr-code-badge" id="lrRoomCodeBadge">' + esc(activeRoom.room_code) + '</span>' +
            roleBadge +
          '</div>' +
          '<div class="fr-actions">' +
            '<button type="button" class="small ghost" id="lrToggleSidebarBtn" title="ซ่อน/แสดงแถบเซ็ตเพลงสำหรับหน้าจอ iPad">' +
              (stageWide ? '📋 แสดงเซ็ต' : '🖥️ ขยายเต็มจอ') +
            '</button>' +
            '<button type="button" class="small ghost" id="lrCopyCodeBtn">📋 คัดลอกโค้ด</button>' +
            (isHost
              ? '<button type="button" class="small danger" id="lrCloseRoomBtn">⏹ ปิดห้อง</button>'
              : '<button type="button" class="small ghost" id="lrLeaveRoomBtn">← ออกจากห้อง</button>') +
          '</div>' +
        '</div>' +

        '<div class="lr-online-bar" id="lrOnlineBar"></div>' +

        '<div class="lr-midi-bar">' +
          '<span>🎹 <strong>MIDI Footswitch:</strong> ' +
            (isHost
              ? 'เหยียบเปลี่ยนเพลงเพื่อซิงก์สมาชิกทุกคนในห้องอัตโนมัติ'
              : (localOverride
                ? 'โหมดดูอิสระเฉพาะเครื่องนี้ (ไม่กระทบห้อง)'
                : 'ล็อกตาม Host อัตโนมัติ (เฉพาะ Host เปลี่ยนเพลงทั้งห้อง)')) +
          '</span>' +
          (!isHost
            ? '<div class="fr-actions">' +
                '<button type="button" class="small ghost" id="lrToggleOverrideBtn">' +
                  (localOverride ? '🔗 กลับไปซิงก์ตาม Host' : '🔓 ดูอิสระเฉพาะเครื่องนี้') +
                '</button>' +
              '</div>'
            : '') +
        '</div>' +

        '<div class="lr-stage-body' + (stageWide ? ' wide-stage' : '') + '">' +
          // Left: Setlist Queue
          '<aside class="lr-setlist-panel">' +
            '<div class="lr-setlist-head">' +
              '<span class="fr-sec-title" id="lrSetlistHeadTitle">🎼 เซ็ตเพลง (' + (setlistSearchQuery.trim()
                ? ('พบ ' + songs.reduce(function (acc, s, i) { return acc + (matchesSongQuery(s, i, setlistSearchQuery) ? 1 : 0); }, 0) + '/' + songs.length)
                : songs.length) + ')</span>' +
              '<div style="display:flex;gap:4px;flex-wrap:wrap">' +
                (isHost && activeRoom && activeRoom.setlist_id
                  ? '<button type="button" class="small ghost" id="lrSyncPlaylistBtn" title="ดึงรายการเพลงล่าสุดจากเพลย์ลิสต์ที่ผูกไว้">🔄 ซิงก์เซ็ต</button>'
                  : '') +
                (isHost && songs.length > 1
                  ? '<button type="button" class="small ' + (setlistReorderMode ? 'primary' : 'ghost') + '" id="lrReorderSetlistBtn" title="ลากหรือกดย้ายลำดับเพลง">' + (setlistReorderMode ? '✕ เสร็จ' : '↕️ จัดลำดับ') + '</button>'
                  : '') +
                (isHost && songs.length
                  ? '<button type="button" class="small ' + (setlistBulkMode ? 'primary' : 'ghost') + '" id="lrBulkSetlistBtn">' + (setlistBulkMode ? '✕ เสร็จ' : '☑️ ลบ') + '</button>'
                  : '') +
                (isHost && onAddSongRequest
                  ? '<button type="button" class="small primary" id="lrAddSongBtn">➕ เพิ่มเพลง</button>'
                  : '') +
              '</div>' +
            '</div>' +
            (songs.length
              ? '<div class="lr-list-search">' +
                  '<span class="lr-list-search-icon" aria-hidden="true">🔍</span>' +
                  '<input type="search" id="lrSetlistSearchInput" class="lr-list-search-input" placeholder="ค้นหาเพลงในเซ็ต..." value="' + esc(setlistSearchQuery) + '" autocomplete="off" autocapitalize="none" aria-label="ค้นหาเพลงในเซ็ต">' +
                  '<button type="button" id="lrSetlistSearchClear" class="lr-list-search-clear"' + (setlistSearchQuery ? '' : ' hidden') + ' aria-label="ล้างคำค้นหา">✕</button>' +
                '</div>'
              : '') +
            (isHost && setlistBulkMode
              ? '<div style="display:flex;gap:6px;flex-wrap:wrap;padding:6px;border-radius:8px;background:rgba(255,255,255,0.04)">' +
                  '<button type="button" class="small ghost" id="lrBulkSelectAllBtn">' +
                    (songs.length && songs.every(function (_s, i) { return setlistSelectedIndices.has(i); }) ? 'ล้างที่เลือก' : '☑️ ทั้งหมด') +
                  '</button>' +
                  '<button type="button" class="small danger" id="lrBulkRemoveBtn">🗑 ลบ (' + setlistSelectedIndices.size + ')</button>' +
                '</div>'
              : '') +
            '<div class="lr-setlist-list" id="lrSetlistList">' +
              renderSetlistItemsHtml(songs, curIdx, canControl, setlistSearchQuery) +
            '</div>' +
          '</aside>' +

          // Right: Live Chord Stage
          '<section class="lr-chord-stage">' +
            '<div class="lr-controls-bar">' +
              '<div>' +
                '<h3 id="lrCurrentSongTitle" style="margin:0;font-size:1.25rem">' + esc(curSong ? curSong.title : 'ไม่มีเพลง') + '</h3>' +
                '<div class="fr-user-sub" id="lrCurrentSongArtist">' + esc(curSong ? (curSong.artist || '') : '') + '</div>' +
              '</div>' +
              '<div class="lr-nav-controls">' +
                (isHost && onAddSongRequest
                  ? '<button type="button" class="small secondary lr-touch-btn" id="lrQuickSearchBtn">🔍 ค้นหาเพลงต่อไป</button>'
                  : '') +
                '<button type="button" class="small lr-touch-btn" id="lrPrevSongBtn"' + (!canControl || curIdx <= 0 ? ' disabled' : '') + '>⏮ ก่อนหน้า</button>' +
                '<span class="badge dim" id="lrSongCounter">' + (curIdx + 1) + ' / ' + songs.length + '</span>' +
                '<button type="button" class="small primary lr-touch-btn" id="lrNextSongBtn"' + (!canControl || curIdx >= songs.length - 1 ? ' disabled' : '') + '>ถัดไป ⏭</button>' +
              '</div>' +
            '</div>' +

            '<div class="lr-key-controls">' +
              '<span class="keyPill">คีย์เดิม <b>' + esc(origKey) + '</b></span>' +
              '<span class="keyPill">คีย์ที่เล่น <b id="lrPlayKeyVal">' + esc(playKey) + '</b> <small id="lrShiftVal">(' + (curShift >= 0 ? '+' + curShift : curShift) + ')</small></span>' +
              '<button type="button" class="small lr-touch-btn" id="lrKeyDownBtn"' + (!canControl || curShift <= -11 ? ' disabled' : '') + '>− ลดคีย์</button>' +
              '<button type="button" class="small ghost lr-touch-btn" id="lrKeyResetBtn"' + (!canControl ? ' disabled' : '') + '>รีเซ็ต</button>' +
              '<button type="button" class="small primary lr-touch-btn" id="lrKeyUpBtn"' + (!canControl || curShift >= 11 ? ' disabled' : '') + '>+ เพิ่มคีย์</button>' +
              '<span class="ctv-btn-group" aria-label="เครื่องหมาย # / b">' +
                '<button type="button" class="ctv-btn' + (accidentalMode === 'auto' ? ' is-active' : '') + '" data-lr-acc="auto">Auto</button>' +
                '<button type="button" class="ctv-btn' + (accidentalMode === 'sharp' ? ' is-active' : '') + '" data-lr-acc="sharp">♯</button>' +
                '<button type="button" class="ctv-btn' + (accidentalMode === 'flat' ? ' is-active' : '') + '" data-lr-acc="flat">♭</button>' +
              '</span>' +
              modeSwitchHtml +
            '</div>' +

            sheetHtml +
          '</section>' +
        '</div>' +
        floatingSetlistHtml +
      '</div>';

      var prevPanel = rootEl.querySelector('.lr-setlist-panel');
      var prevList = rootEl.querySelector('#lrSetlistList');
      var prevFloatList = rootEl.querySelector('.lr-floating-setlist-list');
      var savedPanelTop = prevPanel ? prevPanel.scrollTop : 0;
      var savedListTop = prevList ? prevList.scrollTop : 0;
      var savedFloatTop = prevFloatList ? prevFloatList.scrollTop : 0;
      var focusedSearchId = '';
      var focusedSelStart = null;
      var focusedSelEnd = null;
      if (document.activeElement && (document.activeElement.id === 'lrFloatSearchInput' || document.activeElement.id === 'lrSetlistSearchInput')) {
        focusedSearchId = document.activeElement.id;
        try {
          focusedSelStart = document.activeElement.selectionStart;
          focusedSelEnd = document.activeElement.selectionEnd;
        } catch (_) {}
      }
      var songIdxChanged = curIdx !== lastScrolledSongIdx;
      lastScrolledSongIdx = curIdx;

      rootEl.innerHTML = html;

      var nextPanel = rootEl.querySelector('.lr-setlist-panel');
      var nextList = rootEl.querySelector('#lrSetlistList');
      var nextFloatList = rootEl.querySelector('.lr-floating-setlist-list');
      if (nextPanel && savedPanelTop > 0) nextPanel.scrollTop = savedPanelTop;
      if (nextList && savedListTop > 0) nextList.scrollTop = savedListTop;
      if (nextFloatList && savedFloatTop > 0) nextFloatList.scrollTop = savedFloatTop;

      if (focusedSearchId) {
        var restoreInput = rootEl.querySelector('#' + focusedSearchId);
        if (restoreInput) {
          try {
            restoreInput.focus({ preventScroll: true });
            if (focusedSelStart !== null && focusedSelEnd !== null) {
              restoreInput.setSelectionRange(focusedSelStart, focusedSelEnd);
            }
          } catch (_) {}
        }
      }

      if (songIdxChanged) {
        var activeLeftBtn = rootEl.querySelector('#lrSetlistList .active');
        if (activeLeftBtn && typeof activeLeftBtn.scrollIntoView === 'function') {
          try { activeLeftBtn.scrollIntoView({ block: 'nearest' }); } catch (_) {}
        }
        var activeFloatBtn = rootEl.querySelector('.lr-floating-setlist-list .active');
        if (activeFloatBtn && typeof activeFloatBtn.scrollIntoView === 'function') {
          try { activeFloatBtn.scrollIntoView({ block: 'nearest' }); } catch (_) {}
        }
      }

      renderOnlineBar();
      bindActiveRoomEvents(curIdx, curShift);
      if (prewarmSongs && songs.length > 1) {
        prewarmSongs(songs, curIdx);
      }
    }

    function renderFloatingSetlistItemsHtml(songs, curIdx, query) {
      var q = String(query || '').trim();
      var rows = [];
      for (var idx = 0; idx < songs.length; idx++) {
        var s = songs[idx];
        if (q && !matchesSongQuery(s, idx, q)) continue;
        var activeCls = idx === curIdx ? ' active' : '';
        rows.push(
          '<button type="button" class="lr-floating-song-btn' + activeCls + '" data-lr-float-idx="' + idx + '">' +
            '<span class="lr-song-label">' + (idx + 1) + '. ' + esc(s.title) + '</span>' +
            '<small>' + esc(s.key || '-') + '</small>' +
          '</button>'
        );
      }
      if (!rows.length && q) {
        return '<div class="lr-list-search-empty">ไม่พบเพลง “' + esc(q) + '”</div>';
      }
      return rows.join('');
    }

    function renderSetlistItemsHtml(songs, curIdx, canControl, query) {
      var q = String(query || '').trim();
      var rows = [];
      for (var idx = 0; idx < songs.length; idx++) {
        var s = songs[idx];
        if (q && !matchesSongQuery(s, idx, q)) continue;
        var activeCls = idx === curIdx ? ' active' : '';
        if (isHost && setlistReorderMode) {
          rows.push('<div class="lr-reorder-row' + activeCls + '" data-lr-reorder-idx="' + idx + '">' +
            '<span class="lr-drag-handle" title="ลากเพื่อจัดลำดับ">⠿</span>' +
            (onQuickMove
              ? '<button type="button" class="lr-order-jump-btn" data-lr-mv-jump="' + idx + '" title="แตะเพื่อย้ายคิวด่วน">#' + (idx + 1) + '</button>'
              : '') +
            '<span class="lr-song-label" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + (idx + 1) + '. ' + esc(s.title) + '</span>' +
            '<button type="button" class="small ghost" data-lr-mv-top="' + idx + '" title="ย้ายขึ้นบนสุด"' + (idx === 0 ? ' disabled' : '') + ' style="padding:3px 6px;min-height:30px">⏫</button>' +
            '<button type="button" class="small ghost" data-lr-mv-up="' + idx + '" title="เลื่อนขึ้น"' + (idx === 0 ? ' disabled' : '') + ' style="padding:3px 6px;min-height:30px">↑</button>' +
            '<button type="button" class="small ghost" data-lr-mv-down="' + idx + '" title="เลื่อนลง"' + (idx === songs.length - 1 ? ' disabled' : '') + ' style="padding:3px 6px;min-height:30px">↓</button>' +
          '</div>');
          continue;
        }
        if (isHost && setlistBulkMode) {
          var checked = setlistSelectedIndices.has(idx) ? ' checked' : '';
          rows.push('<label class="lr-song-btn' + activeCls + '" style="display:flex;align-items:center;gap:8px;cursor:pointer">' +
            '<input type="checkbox" data-lr-bulk-idx="' + idx + '"' + checked + ' style="width:18px;height:18px;flex-shrink:0;accent-color:#10b981">' +
            '<span class="lr-song-label" style="flex:1">' + (idx + 1) + '. ' + esc(s.title) + '</span>' +
            '<small class="badge dim">' + esc(s.key || '-') + '</small>' +
          '</label>');
          continue;
        }
        rows.push('<button type="button" class="lr-song-btn' + activeCls + '" data-lr-song-idx="' + idx + '"' + (!canControl ? ' disabled' : '') + '>' +
          '<span class="lr-song-label">' + (idx + 1) + '. ' + esc(s.title) + '</span>' +
          '<small class="badge dim">' + esc(s.key || '-') + '</small>' +
        '</button>');
      }
      if (!rows.length && q) {
        return '<div class="lr-list-search-empty">ไม่พบเพลง “' + esc(q) + '”</div>';
      }
      return rows.join('');
    }

    function bindActiveRoomEvents(curIdx, curShift) {
      var toggleSidebarBtn = rootEl.querySelector('#lrToggleSidebarBtn');
      if (toggleSidebarBtn) {
        toggleSidebarBtn.onclick = function () {
          stageWide = !stageWide;
          render();
        };
      }

      var floatToggleBtn = rootEl.querySelector('#lrFloatToggleBtn');
      if (floatToggleBtn) {
        floatToggleBtn.onclick = function () {
          floatingCollapsed = !floatingCollapsed;
          render();
        };
      }

      function bindSetlistReorderControls() {
        rootEl.querySelectorAll('[data-lr-mv-jump]').forEach(function (b) {
          b.onclick = function (e) {
            e.stopPropagation();
            if (!onQuickMove) return;
            var i = Number(b.dataset.lrMvJump);
            var listNow = getSnapshotSongs();
            var item = listNow[i];
            if (!item) return;
            onQuickMove(item.title || ('เพลง #' + (i + 1)), i, listNow.length, function (f, t) {
              hostMoveSongOrder(f, t);
            });
          };
        });
        rootEl.querySelectorAll('[data-lr-mv-top]').forEach(function (b) {
          b.onclick = function () { hostMoveSongOrder(Number(b.dataset.lrMvTop), 0); };
        });
        rootEl.querySelectorAll('[data-lr-mv-up]').forEach(function (b) {
          b.onclick = function () {
            var i = Number(b.dataset.lrMvUp);
            hostMoveSongOrder(i, Math.max(0, i - 1));
          };
        });
        rootEl.querySelectorAll('[data-lr-mv-down]').forEach(function (b) {
          b.onclick = function () {
            var i = Number(b.dataset.lrMvDown);
            hostMoveSongOrder(i, Math.min(getSnapshotSongs().length - 1, i + 1));
          };
        });

        var lrSetlistContainer = rootEl.querySelector('#lrSetlistList');
        if (lrSetlistContainer && isHost && setlistReorderMode) {
          lrSetlistContainer.querySelectorAll('.lr-drag-handle').forEach(function (handle) {
            handle.onpointerdown = function (e) {
              var srcRow = handle.closest('[data-lr-reorder-idx]');
              if (!srcRow) return;
              e.preventDefault();
              e.stopPropagation();
              var fromIdx = Number(srcRow.dataset.lrReorderIdx);
              var targetIdx = fromIdx;
              var lastX = e.clientX;
              var lastY = e.clientY;
              var pointerId = e.pointerId;
              var autoScrollRaf = null;
              var finished = false;
              var panelEl = rootEl.querySelector('.lr-setlist-panel');

              isDraggingSetlist = true;
              srcRow.classList.add('is-dragging');
              try { handle.setPointerCapture(pointerId); } catch (_) {}

              function clearOver() {
                if (!lrSetlistContainer.isConnected) return;
                lrSetlistContainer.querySelectorAll('[data-lr-reorder-idx]').forEach(function (el) {
                  el.classList.remove('is-drag-over');
                });
              }
              function updateOverAt(cx, cy) {
                if (!srcRow.isConnected || !lrSetlistContainer.isConnected) return;
                clearOver();
                var hit = document.elementFromPoint(cx, cy);
                var overEl = hit ? hit.closest('[data-lr-reorder-idx]') : null;
                if (overEl && lrSetlistContainer.contains(overEl)) {
                  var nextIdx = Number(overEl.dataset.lrReorderIdx);
                  if (!isNaN(nextIdx)) {
                    targetIdx = nextIdx;
                    if (targetIdx !== fromIdx) overEl.classList.add('is-drag-over');
                  }
                }
              }
              function stepAutoScroll() {
                if (finished || !srcRow.isConnected) {
                  autoScrollRaf = null;
                  return;
                }
                var scrolled = false;
                if (panelEl && panelEl.scrollHeight > panelEl.clientHeight + 4) {
                  var pr = panelEl.getBoundingClientRect();
                  var pEdge = 56;
                  if (lastY < pr.top + pEdge) {
                    panelEl.scrollTop -= Math.ceil(((pr.top + pEdge - lastY) / pEdge) * 12);
                    scrolled = true;
                  } else if (lastY > pr.bottom - pEdge) {
                    panelEl.scrollTop += Math.ceil(((lastY - (pr.bottom - pEdge)) / pEdge) * 12);
                    scrolled = true;
                  }
                } else {
                  var wEdge = 72;
                  if (lastY < wEdge) {
                    window.scrollBy(0, -Math.ceil(((wEdge - lastY) / wEdge) * 14));
                    scrolled = true;
                  } else if (lastY > window.innerHeight - wEdge) {
                    window.scrollBy(0, Math.ceil(((lastY - (window.innerHeight - wEdge)) / wEdge) * 14));
                    scrolled = true;
                  }
                }
                if (scrolled) {
                  updateOverAt(lastX, lastY);
                  autoScrollRaf = requestAnimationFrame(stepAutoScroll);
                } else {
                  autoScrollRaf = null;
                }
              }
              function onMoveEv(ev) {
                if (finished) return;
                if (!srcRow.isConnected) {
                  finish(false);
                  return;
                }
                lastX = ev.clientX;
                lastY = ev.clientY;
                updateOverAt(lastX, lastY);
                if (!autoScrollRaf) {
                  autoScrollRaf = requestAnimationFrame(stepAutoScroll);
                }
              }
              function finish(commit) {
                if (finished) return;
                finished = true;
                if (autoScrollRaf) {
                  cancelAnimationFrame(autoScrollRaf);
                  autoScrollRaf = null;
                }
                window.removeEventListener('pointermove', onMoveEv);
                window.removeEventListener('pointerup', onUpEv);
                window.removeEventListener('pointercancel', onCancelEv);
                handle.removeEventListener('lostpointercapture', onCancelEv);
                try {
                  if (handle.hasPointerCapture && handle.hasPointerCapture(pointerId)) {
                    handle.releasePointerCapture(pointerId);
                  }
                } catch (_) {}
                isDraggingSetlist = false;
                srcRow.classList.remove('is-dragging');
                clearOver();
                if (commit && srcRow.isConnected && !isNaN(fromIdx) && !isNaN(targetIdx) && targetIdx !== fromIdx) {
                  deferredRenderAfterDrag = false;
                  hostMoveSongOrder(fromIdx, targetIdx);
                } else if (deferredRenderAfterDrag) {
                  deferredRenderAfterDrag = false;
                  render();
                }
              }
              function onUpEv() { finish(true); }
              function onCancelEv() { finish(false); }

              window.addEventListener('pointermove', onMoveEv);
              window.addEventListener('pointerup', onUpEv);
              window.addEventListener('pointercancel', onCancelEv);
              handle.addEventListener('lostpointercapture', onCancelEv);
            };
          });
        }
      }

      async function hostMoveSongOrder(fromIdx, toIdx) {
        if (!isHost || !activeRoom || fromIdx === toIdx) return;
        var songs = getSnapshotSongs().slice();
        if (fromIdx < 0 || fromIdx >= songs.length || toIdx < 0 || toIdx >= songs.length) return;
        var liveCurIdx = getDisplayedIndex();
        var curPlayingSong = songs[liveCurIdx] || null;
        var curPlayingId = curPlayingSong ? curPlayingSong.id : null;
        var moved = songs.splice(fromIdx, 1)[0];
        songs.splice(toIdx, 0, moved);

        var nextCurIdx = curPlayingId
          ? songs.findIndex(function (s) { return s && s.id === curPlayingId; })
          : liveCurIdx;
        if (nextCurIdx < 0) nextCurIdx = 0;

        var mySeq = ++reorderSeq;
        activeRoom.setlist_snapshot = songs;
        activeRoom.current_song_index = nextCurIdx;
        activeRoom.current_song_id = songs[nextCurIdx] ? songs[nextCurIdx].id : null;
        localSongIndex = nextCurIdx;
        lastScrolledSongIdx = nextCurIdx;
        roomSetlistCustomized = true;

        // Partial DOM update: update setlist rows, counter & Lightbox WITHOUT destroying #lrChordGallery
        var listEl = rootEl.querySelector('#lrSetlistList');
        if (listEl) {
          var panelEl = rootEl.querySelector('.lr-setlist-panel');
          var savedPanelTop = panelEl ? panelEl.scrollTop : 0;
          var savedListTop = listEl.scrollTop;
          listEl.innerHTML = renderSetlistItemsHtml(songs, nextCurIdx, true, setlistSearchQuery);
          if (panelEl && savedPanelTop > 0) panelEl.scrollTop = savedPanelTop;
          if (savedListTop > 0) listEl.scrollTop = savedListTop;
          var counterEl = rootEl.querySelector('#lrSongCounter');
          if (counterEl) counterEl.textContent = (nextCurIdx + 1) + ' / ' + songs.length;
          var prevBtnEl = rootEl.querySelector('#lrPrevSongBtn');
          if (prevBtnEl) prevBtnEl.disabled = nextCurIdx <= 0;
          var nextBtnEl = rootEl.querySelector('#lrNextSongBtn');
          if (nextBtnEl) nextBtnEl.disabled = nextCurIdx >= songs.length - 1;
          bindSetlistReorderControls();
        } else {
          render();
        }

        if (onUpdateLightboxImage) {
          onUpdateLightboxImage('', { songs: songs, currentIndex: nextCurIdx, keepImage: true });
        }

        try {
          var synced = await service.broadcastRoomSetlist(activeRoom, songs);
          if (mySeq !== reorderSeq || !activeRoom) return;
          if (synced && synced.length) activeRoom.setlist_snapshot = synced;
          if (nextCurIdx !== liveCurIdx) {
            await service.broadcastRoomState(activeRoom, {
              current_song_index: nextCurIdx,
              current_song_id: songs[nextCurIdx] ? songs[nextCurIdx].id : null,
              current_key_shift: activeRoom.current_key_shift || 0,
              source: 'reorder'
            });
          }
        } catch (err) {
          if (mySeq === reorderSeq) {
            onToast('ซิงก์ลำดับเพลงไปคลาวด์ไม่สำเร็จ: ' + ((err && err.message) || err), true);
          }
        }
      }

      var syncPlBtn = rootEl.querySelector('#lrSyncPlaylistBtn');
      if (syncPlBtn) {
        syncPlBtn.onclick = async function () {
          syncPlBtn.disabled = true;
          try {
            var ok = await syncLinkedSetlist(null, { silent: false });
            if (!ok) {
              onToast('ไม่พบเพลย์ลิสต์ต้นทาง หรือเพลย์ลิสต์ว่างเปล่า', true);
            }
          } finally {
            if (syncPlBtn.isConnected) syncPlBtn.disabled = false;
          }
        };
      }

      var reorderBtn = rootEl.querySelector('#lrReorderSetlistBtn');
      if (reorderBtn) {
        reorderBtn.onclick = function () {
          setlistReorderMode = !setlistReorderMode;
          if (setlistReorderMode) {
            setlistBulkMode = false;
            setlistSelectedIndices.clear();
          }
          render();
        };
      }

      bindSetlistReorderControls();

      var bulkSetlistBtn = rootEl.querySelector('#lrBulkSetlistBtn');
      if (bulkSetlistBtn) {
        bulkSetlistBtn.onclick = function () {
          setlistBulkMode = !setlistBulkMode;
          if (setlistBulkMode) setlistReorderMode = false;
          if (!setlistBulkMode) setlistSelectedIndices.clear();
          render();
        };
      }

      rootEl.querySelectorAll('[data-lr-bulk-idx]').forEach(function (cb) {
        cb.onchange = function () {
          var i = Number(cb.dataset.lrBulkIdx);
          if (cb.checked) setlistSelectedIndices.add(i);
          else setlistSelectedIndices.delete(i);
          render();
        };
      });

      var bulkSelectAllBtn = rootEl.querySelector('#lrBulkSelectAllBtn');
      if (bulkSelectAllBtn) {
        bulkSelectAllBtn.onclick = function () {
          var songs = getSnapshotSongs();
          var allSel = songs.length > 0 && songs.every(function (_s, i) { return setlistSelectedIndices.has(i); });
          if (allSel) setlistSelectedIndices.clear();
          else songs.forEach(function (_s, i) { setlistSelectedIndices.add(i); });
          render();
        };
      }

      var bulkRemoveBtn = rootEl.querySelector('#lrBulkRemoveBtn');
      if (bulkRemoveBtn) {
        bulkRemoveBtn.onclick = async function () {
          if (!isHost || !activeRoom) return;
          if (!setlistSelectedIndices.size) {
            onToast('กรุณาติ๊กเลือกเพลงที่ต้องการลบก่อน', true);
            return;
          }
          roomSetlistCustomized = true;
          var songs = getSnapshotSongs();
          var curPlaying = songs[activeRoom.current_song_index || 0] || null;
          var curPlayingId = activeRoom.current_song_id || (curPlaying && curPlaying.id) || null;
          var remaining = songs.filter(function (_s, i) { return !setlistSelectedIndices.has(i); });
          if (!remaining.length) {
            onToast('ต้องเหลืออย่างน้อย 1 เพลงในเซ็ตห้อง Live', true);
            return;
          }
          var removedCount = songs.length - remaining.length;
          var synced = await service.broadcastRoomSetlist(activeRoom, remaining);
          var finalList = synced && synced.length ? synced : remaining;
          activeRoom.setlist_snapshot = finalList;

          var nextCurIdx = curPlayingId
            ? finalList.findIndex(function (s) { return s && s.id === curPlayingId; })
            : -1;
          if (nextCurIdx < 0) {
            nextCurIdx = Math.max(0, Math.min(finalList.length - 1, activeRoom.current_song_index || 0));
          }
          activeRoom.current_song_index = nextCurIdx;
          activeRoom.current_song_id = finalList[nextCurIdx] ? finalList[nextCurIdx].id : null;
          localSongIndex = nextCurIdx;

          setlistSelectedIndices.clear();
          setlistBulkMode = false;
          render();
          if (finalList[nextCurIdx]) syncLightboxToSong(finalList[nextCurIdx], nextCurIdx);

          await service.broadcastRoomState(activeRoom, {
            current_song_index: nextCurIdx,
            current_song_id: activeRoom.current_song_id,
            current_key_shift: activeRoom.current_key_shift || 0,
            display_mode: displayMode || activeRoom.display_mode || 'image',
            source: 'bulk_remove'
          });
          onToast('🗑 ลบ ' + removedCount + ' เพลงออกจากเซ็ตห้องแล้ว ✔');
        };
      }

      function bindFloatSongButtons() {
        rootEl.querySelectorAll('[data-lr-float-idx]').forEach(function (btn) {
          btn.onclick = function () {
            hostSelectSong(Number(btn.dataset.lrFloatIdx), { allowMemberLocal: true });
          };
        });
      }
      bindFloatSongButtons();

      function bindSetlistItemHandlers() {
        rootEl.querySelectorAll('[data-lr-song-idx]').forEach(function (btn) {
          btn.onclick = function () {
            hostSelectSong(Number(btn.dataset.lrSongIdx), { source: 'ui' });
          };
        });
        rootEl.querySelectorAll('[data-lr-bulk-idx]').forEach(function (cb) {
          cb.onchange = function () {
            var i = Number(cb.dataset.lrBulkIdx);
            if (cb.checked) setlistSelectedIndices.add(i);
            else setlistSelectedIndices.delete(i);
            render();
          };
        });
        bindSetlistReorderControls();
      }

      var floatSearchInput = rootEl.querySelector('#lrFloatSearchInput');
      var floatSearchClear = rootEl.querySelector('#lrFloatSearchClear');
      if (floatSearchInput) {
        var applyFloatFilter = function () {
          floatSearchQuery = floatSearchInput.value || '';
          if (floatSearchClear) floatSearchClear.hidden = !floatSearchQuery;
          var songsNow = getSnapshotSongs();
          var liveIdx = getDisplayedIndex();
          var floatListEl = rootEl.querySelector('#lrFloatSetlistList');
          if (floatListEl) {
            floatListEl.innerHTML = renderFloatingSetlistItemsHtml(songsNow, liveIdx, floatSearchQuery);
            floatListEl.scrollTop = 0;
            bindFloatSongButtons();
          }
          var headTitleEl = rootEl.querySelector('#lrFloatHeadTitle');
          if (headTitleEl) {
            if (floatSearchQuery.trim()) {
              var cnt = songsNow.reduce(function (acc, s, i) { return acc + (matchesSongQuery(s, i, floatSearchQuery) ? 1 : 0); }, 0);
              headTitleEl.textContent = '🎼 คิวเพลง (พบ ' + cnt + '/' + songsNow.length + ')';
            } else {
              headTitleEl.textContent = '🎼 คิวเพลง (' + (liveIdx + 1) + '/' + songsNow.length + ')';
            }
          }
        };
        floatSearchInput.oninput = applyFloatFilter;
        floatSearchInput.onclick = function (e) { e.stopPropagation(); };
        floatSearchInput.onkeydown = function (e) {
          if (e.key === 'Escape') {
            e.stopPropagation();
            if (floatSearchInput.value) {
              floatSearchInput.value = '';
              applyFloatFilter();
            } else {
              floatSearchInput.blur();
            }
          }
        };
        if (floatSearchClear) {
          floatSearchClear.onclick = function (e) {
            e.stopPropagation();
            floatSearchInput.value = '';
            applyFloatFilter();
            floatSearchInput.focus();
          };
        }
      }

      var setlistSearchInput = rootEl.querySelector('#lrSetlistSearchInput');
      var setlistSearchClear = rootEl.querySelector('#lrSetlistSearchClear');
      if (setlistSearchInput) {
        var applySetlistFilter = function () {
          setlistSearchQuery = setlistSearchInput.value || '';
          if (setlistSearchClear) setlistSearchClear.hidden = !setlistSearchQuery;
          var songsNow = getSnapshotSongs();
          var liveIdx = getDisplayedIndex();
          var canCtrl = isHost || localOverride;
          var listEl = rootEl.querySelector('#lrSetlistList');
          if (listEl) {
            listEl.innerHTML = renderSetlistItemsHtml(songsNow, liveIdx, canCtrl, setlistSearchQuery);
            listEl.scrollTop = 0;
            bindSetlistItemHandlers();
          }
          var headEl = rootEl.querySelector('#lrSetlistHeadTitle');
          if (headEl) {
            if (setlistSearchQuery.trim()) {
              var cnt = songsNow.reduce(function (acc, s, i) { return acc + (matchesSongQuery(s, i, setlistSearchQuery) ? 1 : 0); }, 0);
              headEl.textContent = '🎼 เซ็ตเพลง (พบ ' + cnt + '/' + songsNow.length + ')';
            } else {
              headEl.textContent = '🎼 เซ็ตเพลง (' + songsNow.length + ')';
            }
          }
        };
        setlistSearchInput.oninput = applySetlistFilter;
        setlistSearchInput.onkeydown = function (e) {
          if (e.key === 'Escape') {
            e.stopPropagation();
            if (setlistSearchInput.value) {
              setlistSearchInput.value = '';
              applySetlistFilter();
            } else {
              setlistSearchInput.blur();
            }
          }
        };
        if (setlistSearchClear) {
          setlistSearchClear.onclick = function (e) {
            e.stopPropagation();
            setlistSearchInput.value = '';
            applySetlistFilter();
            setlistSearchInput.focus();
          };
        }
      }

      async function setRoomDisplayMode(nextMode) {
        if (!isHost && !localOverride) {
          localOverride = true;
          onToast('🔓 สลับโหมดดูอิสระเฉพาะหน้าจอคุณแล้ว (กด "กลับไปซิงก์ตาม Host" เมื่อต้องการซิงก์ต่อ)');
        }
        displayMode = nextMode === 'text' ? 'text' : 'image';
        render();
        if (isHost && activeRoom) {
          var songs = getSnapshotSongs();
          var idx = activeRoom.current_song_index || 0;
          await service.broadcastRoomState(activeRoom, {
            current_song_index: idx,
            current_song_id: songs[idx] ? songs[idx].id : null,
            current_key_shift: activeRoom.current_key_shift || 0,
            display_mode: displayMode,
            source: 'display_mode'
          });
          onToast('⚡ ซิงก์โหมดแสดงผลทั้งห้องเป็น: ' + (displayMode === 'image' ? '🖼️ รูปภาพทั้งหมด' : '📝 รูปแบบ Text'));
        }
      }

      var modeImageBtn = rootEl.querySelector('#lrModeImageBtn');
      if (modeImageBtn) {
        modeImageBtn.onclick = function () {
          setRoomDisplayMode('image');
        };
      }

      var modeTextBtn = rootEl.querySelector('#lrModeTextBtn');
      if (modeTextBtn) {
        modeTextBtn.onclick = function () {
          setRoomDisplayMode('text');
        };
      }

      var fallbackImgBtn = rootEl.querySelector('#lrFallbackImgBtn');
      if (fallbackImgBtn) {
        fallbackImgBtn.onclick = function () {
          setRoomDisplayMode('image');
        };
      }

      var fallbackTextBtn = rootEl.querySelector('#lrFallbackTextBtn');
      if (fallbackTextBtn) {
        fallbackTextBtn.onclick = function () {
          setRoomDisplayMode('text');
        };
      }

      async function autoRecoverSongImage(songIdx, statusEl) {
        if (!activeRoom) return false;
        var startRoomId = activeRoom.id;
        var initialSongs = getSnapshotSongs();
        var targetSong = initialSongs[songIdx];
        if (!targetSong || !onRefetchSongImage) return false;
        var targetSongId = targetSong.id || null;
        var key = getRecoveryKey(startRoomId, targetSong, songIdx);
        if (autoRecoveryInFlight.has(key)) return autoRecoveryInFlight.get(key);

        var job = (async function () {
          var prevTries = autoRecoveryAttempts.get(key) || 0;
          for (var attempt = prevTries + 1; attempt <= 5; attempt++) {
            autoRecoveryAttempts.set(key, attempt);
            if (!activeRoom || activeRoom.id !== startRoomId) return false;
            if (statusEl && statusEl.isConnected) {
              statusEl.textContent = '⏳ กำลังดาวน์โหลดภาพคอร์ดอัตโนมัติ (รอบที่ ' + attempt + '/5)…';
            }
            try {
              var loaded = await onRefetchSongImage(targetSong);
              if (!activeRoom || activeRoom.id !== startRoomId) return false;
              if (loaded && Array.isArray(loaded.images) && loaded.images.length) {
                var latestSongs = getSnapshotSongs().slice();
                var liveIdx = targetSongId
                  ? latestSongs.findIndex(function (s) { return s && s.id === targetSongId; })
                  : songIdx;
                if (liveIdx < 0 || liveIdx >= latestSongs.length) return false;
                var liveTarget = Object.assign({}, latestSongs[liveIdx], {
                  images: loaded.images.slice()
                });
                if (loaded._ctSongId) liveTarget._ctSongId = loaded._ctSongId;
                if (loaded.src) liveTarget.src = loaded.src;
                latestSongs[liveIdx] = liveTarget;
                activeRoom.setlist_snapshot = latestSongs;
                autoRecoveryAttempts.delete(key);
                if (isHost && activeRoom && activeRoom.id === startRoomId && typeof service.broadcastRoomSetlist === 'function') {
                  try {
                    var synced = await service.broadcastRoomSetlist(activeRoom, latestSongs);
                    if (activeRoom && activeRoom.id === startRoomId && synced && synced.length) {
                      activeRoom.setlist_snapshot = synced;
                    }
                  } catch (_) {}
                }
                if (activeRoom && activeRoom.id === startRoomId && getDisplayedIndex() === liveIdx) {
                  render();
                  syncLightboxToSong(liveTarget, liveIdx);
                }
                return true;
              }
            } catch (_) {}
            await new Promise(function (r) { setTimeout(r, Math.min(4000, 1200 * attempt)); });
          }
          if (activeRoom && activeRoom.id === startRoomId && getDisplayedIndex() === songIdx) {
            render();
          }
          return false;
        })().finally(function () {
          autoRecoveryInFlight.delete(key);
        });

        autoRecoveryInFlight.set(key, job);
        return job;
      }

      async function handleRefetchSongImage(btnEl) {
        var songs = getSnapshotSongs();
        var liveIdx = getDisplayedIndex();
        var targetSong = songs[liveIdx];
        if (!targetSong || !onRefetchSongImage) return;
        var key = getRecoveryKey(activeRoom && activeRoom.id, targetSong, liveIdx);
        autoRecoveryAttempts.delete(key);
        if (btnEl) {
          btnEl.disabled = true;
          btnEl.textContent = '⏳ กำลังค้นหาภาพใหม่…';
        }
        var ok = await autoRecoverSongImage(liveIdx, null);
        if (ok) {
          onToast('ดึงภาพคอร์ด “' + targetSong.title + '” ใหม่สำเร็จ ✔');
          return;
        }
        onToast('ยังไม่พบภาพคอร์ดสำหรับเพลงนี้', true);
        if (btnEl && btnEl.isConnected) {
          btnEl.disabled = false;
          btnEl.textContent = '🔄 ดึงภาพใหม่อีกครั้ง';
        }
      }

      var refetchImgBtn = rootEl.querySelector('#lrRefetchImgBtn');
      if (refetchImgBtn) {
        refetchImgBtn.onclick = function () {
          handleRefetchSongImage(refetchImgBtn);
        };
      }

      var autoRecoverBox = rootEl.querySelector('#lrAutoRecoverBox[data-lr-autorecover="1"]');
      if (autoRecoverBox && onRefetchSongImage) {
        var msgEl = rootEl.querySelector('#lrAutoRecoverMsg');
        autoRecoverSongImage(curIdx, msgEl);
      }

      function showBrokenImgBox(imgEl) {
        if (!imgEl || !imgEl.isConnected || imgEl.dataset.errShown) return;
        imgEl.dataset.errShown = '1';
        imgEl.hidden = true;
        var box = document.createElement('div');
        box.className = 'sheetImgError';
        box.style.margin = '10px auto';
        var msgDiv = document.createElement('div');
        msgDiv.textContent = onRefetchSongImage
          ? '⏳ ภาพไม่ขึ้น — กำลังค้นหาและดาวน์โหลดภาพใหม่ให้อัตโนมัติ…'
          : 'ไม่สามารถโหลดภาพคอร์ดได้';
        box.appendChild(msgDiv);
        var row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:8px';
        var retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'small primary';
        retryBtn.textContent = '🔄 ลองโหลดใหม่';
        retryBtn.onclick = function () {
          box.remove();
          imgEl.hidden = false;
          delete imgEl.dataset.errShown;
          imgEl.dataset.fallbackStep = '0';
          var orig = imgEl.dataset.origSrc || imgEl.src;
          if (orig) {
            imgEl.src = /^https?:\/\//i.test(orig)
              ? (orig + (orig.includes('?') ? '&' : '?') + '_t=' + Date.now())
              : orig;
          }
        };
        row.appendChild(retryBtn);
        if (onRefetchSongImage) {
          var searchBtn = document.createElement('button');
          searchBtn.type = 'button';
          searchBtn.className = 'small';
          searchBtn.textContent = '🔍 ดึงภาพใหม่เดี๋ยวนี้';
          searchBtn.onclick = function () {
            handleRefetchSongImage(searchBtn);
          };
          row.appendChild(searchBtn);
        }
        box.appendChild(row);
        imgEl.parentNode.insertBefore(box, imgEl.nextSibling);

        if (onRefetchSongImage) {
          autoRecoverSongImage(curIdx, msgDiv).then(function (ok) {
            if (!ok && msgDiv.isConnected) {
              msgDiv.textContent = 'ยังไม่สามารถดึงภาพคอร์ดอัตโนมัติได้ — กดปุ่มด้านล่างเพื่อลองใหม่';
            }
          });
        }
      }

      rootEl.querySelectorAll('img[data-lr-img-key]').forEach(function (imgEl) {
        var key = imgEl.dataset.lrImgKey;
        if (!key || !resolveImageUrl) {
          showBrokenImgBox(imgEl);
          return;
        }
        resolveImageUrl(key).then(function (resolvedUrl) {
          if (resolvedUrl && imgEl.isConnected) {
            imgEl.dataset.origSrc = resolvedUrl;
            imgEl.src = resolvedUrl;
          } else if (imgEl.isConnected) {
            showBrokenImgBox(imgEl);
          }
        }).catch(function () {
          if (imgEl.isConnected) showBrokenImgBox(imgEl);
        });
      });

      rootEl.querySelectorAll('[data-lr-acc]').forEach(function (accBtn) {
        accBtn.onclick = function () {
          accidentalMode = accBtn.dataset.lrAcc || 'auto';
          render();
        };
      });

      rootEl.querySelectorAll('#lrChordSheet .ctv-chord-pill').forEach(function (pill) {
        pill.onclick = function () {
          if (onChordClick && pill.dataset.chord) {
            onChordClick(pill.dataset.chord);
          }
        };
      });

      var addSongBtn = rootEl.querySelector('#lrAddSongBtn');
      var quickSearchBtn = rootEl.querySelector('#lrQuickSearchBtn');
      var openRoomPicker = function () {
        if (!onAddSongRequest) return;
        onAddSongRequest({
          room: activeRoom,
          existingSongs: getSnapshotSongs(),
          onAddSong: function (song) { return hostAddSongToRoom(song); }
        });
      };
      if (addSongBtn) addSongBtn.onclick = openRoomPicker;
      if (quickSearchBtn) quickSearchBtn.onclick = openRoomPicker;

      rootEl.querySelectorAll('.lr-chord-img').forEach(function (img) {
        if (img.src && !img.dataset.origSrc) img.dataset.origSrc = img.src;
        img.onload = function () {
          if (img.naturalWidth === 0) {
            img.onerror();
            return;
          }
          if (cacheImageUrl && img.src && /^https?:\/\//i.test(img.src)) {
            var listSongs = getSnapshotSongs();
            var curSongObj = listSongs[getDisplayedIndex()] || null;
            cacheImageUrl(img.src, { song: curSongObj });
          }
        };
        img.onerror = function () {
          var step = Number(img.dataset.fallbackStep || '0');
          var rawOrig = img.dataset.origSrc || img.src || '';
          if (/^https?:\/\//i.test(rawOrig)) {
            var baseOrig = rawOrig.replace(/^https:\/\/(?:wsrv\.nl|images\.weserv\.nl)\/\?url=([^&]+).*$/i, function (_m, enc) {
              try { return decodeURIComponent(enc); } catch (_) { return rawOrig; }
            });
            if (step === 0) {
              img.dataset.fallbackStep = '1';
              img.src = 'https://wsrv.nl/?url=' + encodeURIComponent(baseOrig) + '&output=webp&q=85&w=1400&we';
              return;
            }
            if (step === 1) {
              img.dataset.fallbackStep = '2';
              img.src = 'https://images.weserv.nl/?url=' + encodeURIComponent(baseOrig) + '&output=png&we';
              return;
            }
            if (step === 2) {
              img.dataset.fallbackStep = '3';
              img.src = baseOrig + (baseOrig.includes('?') ? '&' : '?') + '_retry=' + Date.now();
              return;
            }
          }
          showBrokenImgBox(img);
        };
        img.onclick = function () {
          if (onOpenLightbox && img.src) {
            onOpenLightbox(img.src, {
              songs: getSnapshotSongs(),
              currentIndex: getDisplayedIndex(),
              onSelectSong: function (idx) { return hostSelectSong(idx, { allowMemberLocal: true }); }
            });
          }
        };
        if (img.src && img.complete && img.naturalWidth === 0) {
          img.onerror();
        }
      });

      var copyBtn = rootEl.querySelector('#lrCopyCodeBtn');
      if (copyBtn) {
        copyBtn.onclick = function () {
          var code = activeRoom ? activeRoom.room_code : '';
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(code).catch(function () {});
          }
          onToast('คัดลอกโค้ดห้อง ' + code + ' แล้ว 📋');
        };
      }

      var closeBtn = rootEl.querySelector('#lrCloseRoomBtn');
      if (closeBtn) {
        closeBtn.onclick = async function () {
          if (!activeRoom) return;
          if (typeof confirm === 'function' && !confirm('ยืนยันปิดห้อง Live Room นี้? สมาชิกทุกคนในวงจะถูกออกจากห้องทันที')) {
            return;
          }
          closeBtn.disabled = true;
          try {
            await service.closeRoom(activeRoom);
            onToast('ปิดห้อง Live Room แล้ว');
            await leaveRoom();
          } catch (err) {
            onToast('ปิดห้องไม่สำเร็จ: ' + ((err && err.message) || err), true);
            if (closeBtn.isConnected) closeBtn.disabled = false;
          }
        };
      }

      var leaveBtn = rootEl.querySelector('#lrLeaveRoomBtn');
      if (leaveBtn) {
        leaveBtn.onclick = function () { leaveRoom(); };
      }

      var overrideBtn = rootEl.querySelector('#lrToggleOverrideBtn');
      if (overrideBtn) {
        overrideBtn.onclick = function () {
          localOverride = !localOverride;
          if (!localOverride && activeRoom) {
            localSongIndex = activeRoom.current_song_index || 0;
            localKeyShift = normShift(activeRoom.current_key_shift || 0);
            if (activeRoom.display_mode === 'text' || activeRoom.display_mode === 'image') {
              displayMode = activeRoom.display_mode;
            }
            onToast('🔗 กลับไปซิงก์ตาม Host แล้ว');
            render();
            var songs = getSnapshotSongs();
            if (songs[localSongIndex]) syncLightboxToSong(songs[localSongIndex], localSongIndex);
            manualForceSync(true);
            return;
          } else {
            onToast('🔓 เปิดโหมดดูอิสระเฉพาะหน้าจอคุณแล้ว');
          }
          render();
        };
      }

      rootEl.querySelectorAll('[data-lr-song-idx]').forEach(function (btn) {
        btn.onclick = function () {
          hostSelectSong(Number(btn.dataset.lrSongIdx), { source: 'ui' });
        };
      });

      var prevBtn = rootEl.querySelector('#lrPrevSongBtn');
      if (prevBtn) prevBtn.onclick = function () { hostStepSong(-1, { source: 'ui' }); };

      var nextBtn = rootEl.querySelector('#lrNextSongBtn');
      if (nextBtn) nextBtn.onclick = function () { hostStepSong(1, { source: 'ui' }); };

      var keyDownBtn = rootEl.querySelector('#lrKeyDownBtn');
      if (keyDownBtn) keyDownBtn.onclick = function () { hostChangeKeyShift(curShift - 1); };

      var keyUpBtn = rootEl.querySelector('#lrKeyUpBtn');
      if (keyUpBtn) keyUpBtn.onclick = function () { hostChangeKeyShift(curShift + 1); };

      var keyResetBtn = rootEl.querySelector('#lrKeyResetBtn');
      if (keyResetBtn) keyResetBtn.onclick = function () { hostChangeKeyShift(0); };
    }

    function render() {
      if (!rootEl) return;
      if (isDraggingSetlist && activeRoom) {
        deferredRenderAfterDrag = true;
        return;
      }
      if (activeRoom) {
        renderActiveRoom();
      } else {
        renderLobby();
      }
    }

    function mount(containerEl) {
      rootEl = containerEl;
      render();
    }

    async function openWithBandGroup(groupId) {
      preselectedGroupId = groupId || null;
      await refreshLobbyData();
    }

    async function joinByCodeAndEnter(code, opts) {
      var res = await service.joinRoomByCode(code);
      enterRoom(res.room, opts || {});
      return res.room;
    }

    return {
      mount: mount,
      refresh: async function () {
        if (activeRoom) {
          if (isHost && activeRoom.setlist_id) {
            await syncLinkedSetlist(null, { silent: true });
          }
          render();
          return;
        }
        return refreshLobbyData();
      },
      syncLinkedSetlist: syncLinkedSetlist,
      forceResync: function () { return manualForceSync(false); },
      openWithBandGroup: openWithBandGroup,
      joinByCodeAndEnter: joinByCodeAndEnter,
      handleMidiStep: function (direction) {
        if (!activeRoom) return false;
        return hostStepSong(direction, { source: 'midi' });
      },
      isInActiveRoom: function () { return !!activeRoom; },
      isHost: function () { return isHost; },
      getActiveRoom: function () { return activeRoom; },
      getConnectionStatus: function () { return connectionStatus; }
    };
  }

  root.MellowLiveRoomUI = {
    createLiveRoomUI: createLiveRoomUI
  };
})(typeof window !== 'undefined' ? window : globalThis);
