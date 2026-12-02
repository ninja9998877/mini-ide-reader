using System;
using UnityEngine;

namespace SampleGame.Audio
{
    /// <summary>
    /// One mixer per bus, so volume settings live in one place.
    /// </summary>
    public class AudioBus
    {
        public float Master { get; private set; } = 1f;
        public float Music { get; private set; } = 0.7f;
        public float Sfx { get; private set; } = 1f;

        public void SetMaster(float value)
        {
            Master = Mathf.Clamp01(value);
        }

        public float GainFor(bool isMusic)
        {
            return Master * (isMusic ? Music : Sfx);
        }
    }
}
