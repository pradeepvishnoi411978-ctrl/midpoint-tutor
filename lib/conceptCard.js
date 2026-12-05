/**
 * Single source of truth for the fixed Binary Search lesson in MidPoint.
 */
export const CONCEPT_CARD = Object.freeze({
  title: 'Binary Search',
  array: Object.freeze([3, 8, 12, 17, 23, 31, 38, 42, 56]),
  target: 31,
  reference: Object.freeze({
    initialLow: 0,
    initialHigh: 8,
    iterations: Object.freeze([
      Object.freeze({
        step: 1,
        low: 0,
        high: 8,
        mid: 4,
        value: 23,
        comparison: '23 < 31 (target is greater)',
        update: 'low = 5',
      }),
      Object.freeze({
        step: 2,
        low: 5,
        high: 8,
        mid: 6,
        value: 38,
        comparison: '38 > 31 (target is smaller)',
        update: 'high = 5',
      }),
      Object.freeze({
        step: 3,
        low: 5,
        high: 5,
        mid: 5,
        value: 31,
        comparison: '31 == 31 (found)',
        update: 'return index 5',
      }),
    ]),
    finalIndex: 5,
    middleCount: 3,
    midSequence: Object.freeze([4, 6, 5]),
  }),
  notes: Object.freeze([
    'Input array must be sorted in ascending order.',
    'Uses zero-based indexing (indices 0 through 8).',
    'mid = floor((low + high) / 2).',
    'If arr[mid] < target, set low = mid + 1.',
    'If arr[mid] > target, set high = mid - 1.',
    'Repeat while low <= high; if low > high, the target is absent.',
    'Each step discards about half of the remaining search range.',
    'Time complexity is O(log n); auxiliary space is O(1).',
    'All elements in this array are distinct.',
  ]),
  checkpoints: Object.freeze([
    'why sorted input',
    'how mid is computed',
    'why half can be discarded',
    'how low/high update',
    'why it terminates',
  ]),
  hints: Object.freeze({
    hint1:
      'Start with low = 0 and high = 8. Use mid = floor((low + high) / 2) to find the first middle index, check the value at that index, and compare it with the target 31.',
    hint2:
      'After checking mid = 4 (value 23), 31 is greater than 23, so you can discard indices 0 through 4 and set low = 5 while keeping high = 8. What is the new middle index in the range 5..8, and how do you narrow the range from there?',
  }),
  nextStepOptions: Object.freeze([
    'Trace a search where the target is absent (for example, target 20).',
    'Explain why the input array must be sorted before running Binary Search.',
    'Implement Binary Search in code using low, high, and mid.',
  ]),
  referenceSolutionText: [
    'Reference Solution (Array: [3, 8, 12, 17, 23, 31, 38, 42, 56], Target: 31):',
    '',
    'Step | low | high | mid = floor((low+high)/2) | arr[mid] | Comparison & Update',
    '1    | 0   | 8    | 4                         | 23       | 23 < 31 -> low = 5',
    '2    | 5   | 8    | 6                         | 38       | 38 > 31 -> high = 5',
    '3    | 5   | 5    | 5                         | 31       | 31 == 31 -> Found!',
    '',
    'Result: Target 31 is found at index 5 after inspecting 3 middle elements (mid sequence: 4, 6, 5). Because the array is sorted ascending, each comparison discards about half of the remaining range until low <= high finds the target or low > high.',
  ].join('\n'),
});
