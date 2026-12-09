package app.colors.tv.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class ReturnTest {
    @Test fun sameVideoWhereverItMoved() {
        assertEquals(0, returnIndex(listOf(7, 3, 9), id = 7, index = 2))
        assertEquals(2, returnIndex(listOf(3, 9, 7), id = 7, index = 0))
    }

    @Test fun videoGoneKeepsThePlace() {
        assertEquals(1, returnIndex(listOf(3, 9, 4), id = 7, index = 1))
        assertEquals(2, returnIndex(listOf(3, 9, 4), id = 7, index = 8))  // the list got shorter
        assertEquals(0, returnIndex(emptyList(), id = 7, index = 3))
        assertEquals(0, returnIndex(listOf(1, 2), id = null, index = 0))
    }

    @Test fun homeFollowsTheRowById() {
        val before = listOf("new" to listOf(1, 2, 3), "ch5" to listOf(10, 11, 12, 13))
        assertEquals(1 to 3, returnSpot(before, "ch5", 13, row = 1, col = 3))
        // "Continue watching" appeared on top: the same row, one further down, and the same card.
        val after = listOf("continue" to listOf(13), "new" to listOf(1, 2, 3), "ch5" to listOf(10, 11, 12, 13))
        assertEquals(2 to 3, returnSpot(after, "ch5", 13, row = 1, col = 3))
        // The same video in two rows: the one in the row it was played from.
        assertEquals(0 to 0, returnSpot(after, "continue", 13, row = 0, col = 0))
    }

    @Test fun homeRowGoneKeepsThePlace() {
        val rows = listOf("new" to listOf(1, 2), "ch5" to listOf(10, 11))
        assertEquals(1 to 1, returnSpot(rows, "gone", 99, row = 4, col = 6))
        assertEquals(0 to 0, returnSpot(emptyList(), "ch5", 1, row = 2, col = 2))
        assertEquals(0 to 0, returnSpot(rows, null, null, row = 0, col = 0))  // a fresh Home
    }

    @Test fun homeComesBackToTheChannelAtTheEndOfItsRow() {
        val rows = listOf("new" to rowPlaces(listOf(1, 2, 3), false), "ch5" to rowPlaces(listOf(10, 11), true))
        assertEquals(1 to 2, returnSpot(rows, "ch5", CHANNEL_CARD, row = 1, col = 2))
        // The row no longer ends with its channel: the last video.
        val plain = listOf("new" to listOf(1, 2, 3), "ch5" to listOf(10, 11))
        assertEquals(1 to 1, returnSpot(plain, "ch5", CHANNEL_CARD, row = 1, col = 2))
    }

    @Test fun searchStartsAtTheLineHeLeft() {
        assertEquals(0, searchStart(index = 2, onChannel = true, hasChannels = true))
        assertEquals(1, searchStart(index = 1, onChannel = false, hasChannels = true))  // the first videos, under the channels
        assertEquals(4, searchStart(index = 4, onChannel = false, hasChannels = true))
        assertEquals(3, searchStart(index = 4, onChannel = false, hasChannels = false))
    }

    @Test fun channelSaysHowManyVideos() {
        fun channel(count: Int?) = app.colors.tv.data.ChannelTile(5, "Trains", count, 0, "/p", true)
        assertEquals("All 46 videos", channel(46).allVideos)
        assertEquals("1 video", channel(1).allVideos)
        assertEquals("All videos", channel(null).allVideos)  // the server did not count them
    }
}
