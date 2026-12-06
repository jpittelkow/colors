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
}
