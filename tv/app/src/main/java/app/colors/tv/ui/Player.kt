package app.colors.tv.ui

import android.view.KeyEvent as AndroidKey
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.nativeKeyCode
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import app.colors.tv.data.Card
import app.colors.tv.data.ChannelTile
import app.colors.tv.data.Play
import app.colors.tv.data.Profile
import app.colors.tv.data.Refused
import app.colors.tv.data.TimeState
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private const val SEEK_MS = 10_000L
private const val HIDE_AFTER_MS = 5_000L

/**
 * The player (reference.md, Player). Nothing shows while a video plays; select shows the title, the bar, Back,
 * play/pause, the video's channel and what plays next. The server is told where we are every heartbeat and may say stop (ADR 0011).
 */
@OptIn(UnstableApi::class)
@Composable
fun PlayerScreen(nav: Nav, profile: Profile, itemId: Int, chain: Int, fromStart: Boolean = false) {
    val s = LocalScale.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var play by remember { mutableStateOf<Play?>(null) }
    var time by remember { mutableStateOf<TimeState?>(null) }
    var controls by remember { mutableStateOf(false) }
    var lastKey by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var position by remember { mutableDoubleStateOf(0.0) }
    var duration by remember { mutableDoubleStateOf(0.0) }
    var playing by remember { mutableStateOf(true) }
    var next by remember { mutableStateOf<List<Card>>(emptyList()) }
    var autoplayN by remember { mutableStateOf(2) }
    var between by remember { mutableStateOf(true) }
    var finished by remember { mutableStateOf(false) }
    var onTimeline by remember { mutableStateOf(false) }  // the timeline has the focus: Left/Right move the video
    val root = remember { FocusRequester() }
    val playButton = remember { FocusRequester() }

    val player = remember {
        ExoPlayer.Builder(ctx)
            .setMediaSourceFactory(DefaultMediaSourceFactory(OkHttpDataSource.Factory(nav.api.http)))
            .setSeekBackIncrementMs(SEEK_MS).setSeekForwardIncrementMs(SEEK_MS)
            .build()
    }
    val leveler = remember { Leveler(player) }
    DisposableEffect(Unit) { onDispose { leveler.close(); player.release() } }

    // Keep the screen awake while a video plays, or the TV's screensaver comes up over it after its idle timeout
    // (10 min on the office Chromecast, 2026-11-24). Paused, the screensaver may come as usual.
    val view = LocalView.current
    DisposableEffect(playing) {
        view.keepScreenOn = playing
        onDispose { view.keepScreenOn = false }
    }

    // Home, or another app on top: pause, and tell the server, so no sound plays behind the launcher (2026-11-27).
    // Coming back, he finds it paused with the controls up.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
        if (finished) return@LifecycleEventEffect
        player.pause()
        controls = true
        scope.launch { runCatching { nav.api.heartbeat(profile.id, itemId, player.currentPosition / 1000.0, "paused") } }
    }

    fun stopAndShow(t: TimeState?, note: String = "") {
        player.pause()
        nav.replace(Screen.Stopped(profile, t, note))
    }

    // Ask for playback; every rule is checked again on the server at this moment (ADR 0017).
    LaunchedEffect(itemId) {
        val p = try { nav.api.play(profile.id, itemId) } catch (e: Refused) {
            if (e.reason == "closed") return@LaunchedEffect stopAndShow(e.time)
            nav.toast(e.message); return@LaunchedEffect nav.back()
        } catch (e: Exception) {
            nav.toast("The video didn't start. Try another one."); return@LaunchedEffect nav.back()
        }
        play = p; time = p.time
        leveler.apply(p.audio)  // even out the volume before the first sound (ADR 0041)
        player.setMediaItem(MediaItem.fromUri(p.streamUrl))
        player.prepare()
        if (p.resumeS > 1 && !fromStart) player.seekTo((p.resumeS * 1000).toLong())
        player.playWhenReady = true
        launch {
            runCatching { nav.api.upNext(profile.id, itemId) }.getOrNull()?.let { autoplayN = it.autoplayN; between = it.between; next = it.cards }
        }
    }

    // Where we are, ten times a second: the bar, and skipping the parts a parent or SponsorBlock marked (ADR 0024).
    LaunchedEffect(play) {
        val p = play ?: return@LaunchedEffect
        while (true) {
            val pos = player.currentPosition / 1000.0
            position = pos
            if (player.duration > 0) duration = player.duration / 1000.0
            playing = player.isPlaying
            p.skip.firstOrNull { pos >= it.startS && pos < it.endS - 0.3 }?.let { player.seekTo((it.endS * 1000).toLong()) }
            if (controls && player.isPlaying && System.currentTimeMillis() - lastKey > HIDE_AFTER_MS) {
                controls = false; onTimeline = false
                runCatching { root.requestFocus() }
            }
            delay(100)
        }
    }

    // The heartbeat: counts watched time, saves the resume point, may tell us to stop (ADR 0011, ADR 0012).
    LaunchedEffect(play) {
        val p = play ?: return@LaunchedEffect
        while (!finished) {
            delay(p.heartbeatS * 1000L)
            val state = if (player.isPlaying) "playing" else "paused"
            val beat = runCatching { nav.api.heartbeat(profile.id, itemId, player.currentPosition / 1000.0, state) }.getOrNull() ?: continue
            beat.time?.let { time = it; if (it.lastOne) next = emptyList() }  // nothing comes after the last one
            when (beat.command) {
                "stop" -> return@LaunchedEffect stopAndShow(beat.time, if (beat.reason == "parent") "parent" else "")
                "timeup" -> return@LaunchedEffect stopAndShow(beat.time)
            }
        }
    }

    // The end: tell the server, then, while autoplay allows, the screen between videos with its countdown (ADR 0044),
    // else back to the rows (ADR 0013).
    DisposableEffect(player) {
        val listener = object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) {
                if (state != Player.STATE_ENDED || finished) return
                finished = true
                scope.launch {
                    val beat = runCatching { nav.api.heartbeat(profile.id, itemId, player.duration / 1000.0, "ended") }.getOrNull()
                    if (beat?.command == "timeup" || beat?.command == "stop") return@launch stopAndShow(beat.time)
                    val upcoming = next.firstOrNull()
                    val ended = play?.card
                    if (upcoming == null || ended == null || chain + 1 >= autoplayN) nav.back()
                    else if (between) nav.replace(Screen.Between(profile, ended, next, chain))
                    else nav.replace(Screen.Player(profile, upcoming.id, chain + 1))  // fast autoplay: straight on
                }
            }
        }
        player.addListener(listener)
        onDispose { player.removeListener(listener) }
    }

    // To this video's channel (ADR 0047). The channel's page takes the video's place, so Back from it goes where Back
    // from the video would have. The server hears where he stopped first, so the page shows this video as far as
    // he got; a server that is slow to answer does not hold him here.
    var leaving by remember { mutableStateOf(false) }
    fun toChannel(channel: ChannelTile) {
        if (leaving) return
        leaving = true
        val at = player.currentPosition / 1000.0
        player.pause()
        scope.launch {
            val told = launch { runCatching { nav.api.heartbeat(profile.id, itemId, at, "paused") } }
            withTimeoutOrNull(1_500) { told.join() }
            nav.replace(Screen.Channel(profile, channel.id, focusId = itemId, known = channel))
        }
    }

    fun show() {
        lastKey = System.currentTimeMillis()
        if (!controls) {
            controls = true; onTimeline = false
            scope.launch { delay(50); runCatching { playButton.requestFocus() } }
        }
    }

    Box(
        Modifier.fillMaxSize().background(Color.Black).focusRequester(root).focusable()
            .onPreviewKeyEvent { e ->
                if (e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                lastKey = System.currentTimeMillis()
                when (e.key.nativeKeyCode) {
                    AndroidKey.KEYCODE_BACK -> if (controls) { controls = false; onTimeline = false; runCatching { root.requestFocus() }; true } else {
                        scope.launch { runCatching { nav.api.heartbeat(profile.id, itemId, player.currentPosition / 1000.0, "paused") } }
                        false
                    }
                    AndroidKey.KEYCODE_MEDIA_PLAY_PAUSE, AndroidKey.KEYCODE_MEDIA_PLAY, AndroidKey.KEYCODE_MEDIA_PAUSE -> {
                        if (player.isPlaying) player.pause() else player.play(); show(); true
                    }
                    AndroidKey.KEYCODE_MEDIA_FAST_FORWARD -> { player.seekForward(); show(); true }
                    AndroidKey.KEYCODE_MEDIA_REWIND -> { player.seekBack(); show(); true }
                    // With the timeline focused, Left/Right are caught here, before focus can move: 10 s a press, 30 once
                    // held a moment, a minute held longer (2026-11-27: quick presses slid the focus off the timeline).
                    AndroidKey.KEYCODE_DPAD_LEFT, AndroidKey.KEYCODE_DPAD_RIGHT -> when {
                        !controls -> { if (e.key.nativeKeyCode == AndroidKey.KEYCODE_DPAD_LEFT) player.seekBack() else player.seekForward(); show(); true }
                        onTimeline -> {
                            val held = e.nativeKeyEvent.repeatCount
                            val step = when { held >= 20 -> 60_000L; held >= 6 -> 30_000L; else -> SEEK_MS }
                            val end = if (player.duration > 0) player.duration else Long.MAX_VALUE
                            val by = if (e.key.nativeKeyCode == AndroidKey.KEYCODE_DPAD_LEFT) -step else step
                            player.seekTo((player.currentPosition + by).coerceIn(0L, end))
                            true
                        }
                        else -> false
                    }
                    AndroidKey.KEYCODE_DPAD_CENTER, AndroidKey.KEYCODE_ENTER, AndroidKey.KEYCODE_DPAD_UP, AndroidKey.KEYCODE_DPAD_DOWN ->
                        if (!controls) { show(); true } else false
                    else -> false
                }
            },
    ) {
        AndroidView(
            // The video view never takes the focus: while it rebuffers after a seek it did, and the timeline lost it
            // (2026-11-27).
            factory = { c -> PlayerView(c).apply {
                useController = false; resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT; this.player = player
                isFocusable = false; isFocusableInTouchMode = false
                descendantFocusability = android.view.ViewGroup.FOCUS_BLOCK_DESCENDANTS
            } },
            modifier = Modifier.fillMaxSize(),
        )
        val p = play
        if (p != null && controls) Controls(nav, profile, p.card, p.channel, time, position, duration, playing, next, playButton,
            onChannel = ::toChannel,
            onPlayPause = { if (player.isPlaying) player.pause() else player.play(); lastKey = System.currentTimeMillis() },
            onStartOver = { player.seekTo(0); player.play(); lastKey = System.currentTimeMillis() },
            onTimeline = { onTimeline = it },
            onFocusMove = { lastKey = System.currentTimeMillis() })
        // With the controls up only: the name and a QR code to this child's page for grown-ups. Nothing sits over the
        // picture while it plays, so nothing still can burn into an OLED (Jeff 2026-11-24).
        if (p != null && controls) CornerBadge("${nav.api.server}/admin/#kid/${profile.id}",
            Modifier.align(Alignment.TopEnd).offset(x = -s(40), y = s(40)))
    }
    LaunchedEffect(Unit) { root.soon() }
}

@Composable
private fun Controls(
    nav: Nav, profile: Profile, card: Card, channel: ChannelTile?, time: TimeState?, position: Double, duration: Double, playing: Boolean,
    next: List<Card>, playButton: FocusRequester, onChannel: (ChannelTile) -> Unit, onPlayPause: () -> Unit, onStartOver: () -> Unit, onTimeline: (Boolean) -> Unit,
    onFocusMove: () -> Unit,
) {
    val s = LocalScale.current
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    val peekPx = with(LocalDensity.current) { s(432).roundToPx() }
    // Same channel first, then the rest: the order autoplay follows stays the server's (`next`).
    val rows = remember(next, card.containerId) {
        val same = next.filter { it.containerId == card.containerId }
        val other = next.filter { it.containerId != card.containerId }
        listOfNotNull(
            same.takeIf { it.isNotEmpty() }?.let { "More ${card.containerTitle}" to it },
            other.takeIf { it.isNotEmpty() }?.let { (if (same.isEmpty()) "Up next" else "Something new") to it },
        )
    }
    // The overlay scrolls: the controls fill the first screen with the first row's name and the tops of its
    // pictures showing below, then rows of more videos (2026-11-27: the one row was cut off and couldn't be reached).
    Box(Modifier.fillMaxSize().background(C.PlayerScrim)) {
        LazyColumn(
            state = list, modifier = Modifier.fillMaxSize(), userScrollEnabled = false,
            contentPadding = PaddingValues(bottom = s(1080 - CONTROL_ROW)),
        ) {
            item(key = "controls") {
                Box(Modifier.fillMaxWidth().height(s(CONTROLS_H)).onFocusChanged { if (it.hasFocus) scope.launch { list.animateScrollToItem(0) } }) {
                    Column(Modifier.offset(x = s(96), y = s(96)).width(s(1100)), verticalArrangement = Arrangement.spacedBy(s(16))) {
                        BasicText(card.title, style = text(56, FontWeight.Bold, playful = true).copy(lineHeight = s.sp(72)), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        BasicText(card.containerTitle, style = text(24))
                    }
                    Row(Modifier.align(Alignment.TopEnd).offset(x = -s(BADGE_W + 40 + 32), y = s(96)), horizontalArrangement = Arrangement.spacedBy(s(16)), verticalAlignment = Alignment.CenterVertically) {
                        if (time?.lastOne == true) Row(
                            Modifier.height(s(64)).clip(RoundedCornerShape(s(32))).background(C.PillGlass).padding(start = s(10), end = s(24)),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(s(12)),
                        ) {
                            Box(Modifier.size(s(44)).clip(CircleShape).background(C.Sun), contentAlignment = Alignment.Center) {
                                BasicText("1", style = text(32, FontWeight.Bold, playful = true, color = C.Rail))
                            }
                            BasicText("Last one", style = text(28, FontWeight.Bold))
                        }
                        if (time != null) TimerPill(time)
                    }
                    BasicText(clock(position), Modifier.offset(x = s(96), y = s(664)), style = text(22))
                    BasicText(clock(duration), Modifier.align(Alignment.TopEnd).offset(x = -s(96), y = s(664)), style = text(22))
                    Timeline(position, duration, onPlayPause, onFocusMove, Modifier.offset(x = s(96), y = s(706)).onFocusChanged { onTimeline(it.hasFocus) })
                    Row(Modifier.offset(x = s(96), y = s(780)), horizontalArrangement = Arrangement.spacedBy(s(20))) {
                        Pill("Back", { nav.back() }, icon = Icons.Back, bg = C.PlayerPill)
                        Pill("Start over", onStartOver, icon = Icons.Restart, bg = C.PlayerPill)
                    }
                    // The channel this video is from, at the right of the buttons: OK opens its page.
                    if (channel != null) ChannelPill(channel, { onChannel(channel) }, Modifier.align(Alignment.TopEnd).offset(x = -s(96), y = s(780)), bg = C.PlayerPill)
                    Focusable(onPlayPause, Modifier.align(Alignment.TopCenter).offset(y = s(768)).focusRequester(playButton), onFocus = onFocusMove) { focused ->
                        Box(
                            Modifier.size(s(96)).clip(CircleShape).background(C.Red)
                                .then(if (focused) Modifier.border(s(5), C.Plate, CircleShape) else Modifier.border(s(3), C.Plate.copy(alpha = .6f), CircleShape)),
                            contentAlignment = Alignment.Center,
                        ) {
                            if (playing) Row(horizontalArrangement = Arrangement.spacedBy(s(12))) {
                                repeat(2) { Box(Modifier.width(s(18)).height(s(52)).clip(RoundedCornerShape(s(5))).background(Color.White)) }
                            } else Icon(Icons.Play, 52, Color.White, filled = true)
                        }
                    }
                }
            }
            itemsIndexed(rows, key = { _, r -> r.first }) { ri, (title, cards) ->
                Column(Modifier.height(s(CONTROL_ROW)).padding(top = s(48))) {
                    BasicText(title.uppercase(), Modifier.padding(start = s(96)).height(s(57)), style = text(34, FontWeight.Bold), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    val rowState = rememberLazyListState()
                    LazyRow(state = rowState, contentPadding = PaddingValues(start = s(84), end = s(400)), horizontalArrangement = Arrangement.spacedBy(s(48))) {
                        itemsIndexed(cards, key = { _, c -> c.id }) { ci, c ->
                            VideoCard(c, { nav.replace(Screen.Player(profile, c.id)) }, onFocus = {
                                onFocusMove()
                                scope.launch { list.animateScrollToItem(ri + 1) }
                                scope.launch { if (ci >= 2) rowState.animateScrollToItem(ci - 2, peekPx) else rowState.animateScrollToItem(0) }
                            })
                        }
                    }
                }
            }
        }
    }
}

/** The first screen of the overlay; the first row's name and the tops of its pictures show below it. */
private const val CONTROLS_H = 870
/** One row of videos under the controls: a gap, the name, the cards. */
private const val CONTROL_ROW = 48 + 57 + 426 + 60

/**
 * The timeline (reference.md, Player: x 96-1824, centred on y 730). Up from the buttons focuses it; Left and Right
 * then move 10 seconds, 30 once held a moment, a minute held longer; OK plays or pauses (2026-11-27: it was only a
 * picture, so there was no way to move through a video with the controls up).
 */
@Composable
private fun Timeline(position: Double, duration: Double, onPlayPause: () -> Unit, onFocusMove: () -> Unit, modifier: Modifier) {
    val s = LocalScale.current
    // Left/Right while this has the focus are handled by the player screen's own key handler (onTimeline).
    Focusable(onPlayPause, modifier.width(s(1728)).height(s(48)), onFocus = onFocusMove) { focused ->
        val done = if (duration > 0) (position / duration).toFloat().coerceIn(0f, 1f) else 0f
        val h = if (focused) 12 else 8
        Box(Modifier.align(Alignment.CenterStart).fillMaxWidth().height(s(h)).clip(RoundedCornerShape(s(h / 2))).background(C.ProgressTrack)) {
            Box(Modifier.fillMaxWidth(done).fillMaxHeight().background(if (focused) C.Red else C.Plate))
        }
        // Focused: a round handle where we are, so it reads as something to move.
        if (focused) Box(Modifier.align(Alignment.CenterStart).offset(x = s(1728) * done - s(18)).size(s(36)).clip(CircleShape).background(C.Plate))
    }
}

private const val BADGE_W = 168

/** The corner badge, shown with the controls: "colors" over the grown-ups' QR code on a dark card. */
@Composable
private fun CornerBadge(url: String, modifier: Modifier = Modifier) {
    val s = LocalScale.current
    Column(
        modifier.width(s(BADGE_W)).clip(RoundedCornerShape(s(24))).background(C.PlayerBadge).padding(vertical = s(14)),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(s(8)),
    ) {
        Wordmark(36)
        QrCard(url, 128, "Grown-ups", labelPx = 18, small = true)
    }
}
