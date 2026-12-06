<script setup lang="ts">
const horizontalTicks = Array.from({ length: 13 }, (_, idx) => idx * 100)
const verticalTicks = Array.from({ length: 9 }, (_, idx) => idx * 100)
</script>

<template>
  <div class="pointer-events-none fixed inset-2.5 z-10 border border-white/[0.08]">
    <!-- Top coordinate ticks -->
    <div class="absolute inset-x-0 top-0 flex items-start justify-between px-8">
      <div
        v-for="tick in horizontalTicks"
        :key="`top-${tick}`"
        class="flex flex-col items-center"
      >
        <span class="h-1.5 w-px bg-white/20" />
        <span class="font-numeric mt-0.5 text-[8px] tracking-wider text-white/25">
          {{ String(tick).padStart(4, '0') }}
        </span>
      </div>
    </div>

    <!-- Bottom coordinate ticks -->
    <div class="absolute inset-x-0 bottom-0 flex items-end justify-between px-8">
      <div
        v-for="tick in horizontalTicks"
        :key="`bot-${tick}`"
        class="flex flex-col items-center"
      >
        <span class="h-1.5 w-px bg-white/15" />
      </div>
    </div>

    <!-- Left coordinate ticks -->
    <div class="absolute inset-y-0 left-0 flex flex-col justify-between py-12">
      <div
        v-for="tick in verticalTicks"
        :key="`left-${tick}`"
        class="flex items-center"
      >
        <span class="h-px w-1.5 bg-white/20" />
        <span class="font-numeric ml-1 text-[8px] tracking-wider text-white/25">
          {{ String(tick).padStart(3, '0') }}
        </span>
      </div>
    </div>

    <!-- Right coordinate ticks -->
    <div class="absolute inset-y-0 right-0 flex flex-col justify-between py-12">
      <div
        v-for="tick in verticalTicks"
        :key="`right-${tick}`"
        class="flex items-center"
      >
        <span class="h-px w-1.5 bg-white/15" />
      </div>
    </div>

    <!-- Four international-orange CAD corner registration brackets -->
    <span class="absolute -left-px -top-px h-3 w-3 border-l border-t border-[#FF4D00]/90" />
    <span class="absolute -right-px -top-px h-3 w-3 border-r border-t border-[#FF4D00]/90" />
    <span class="absolute -bottom-px -left-px h-3 w-3 border-b border-l border-[#FF4D00]/90" />
    <span class="absolute -bottom-px -right-px h-3 w-3 border-b border-r border-[#FF4D00]/90" />
  </div>
</template>
