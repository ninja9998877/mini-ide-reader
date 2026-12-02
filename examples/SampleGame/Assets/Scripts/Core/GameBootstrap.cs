using System;
using UnityEngine;

namespace SampleGame.Core
{
    /// <summary>
    /// Entry point: builds the service table, then starts the first wave.
    /// </summary>
    public class GameBootstrap
    {
        public const int MaxPlayers = 4;

        private readonly ServiceLocator _services;

        public GameBootstrap(ServiceLocator services)
        {
            _services = services;
        }

        /// <summary>Runs once before the first frame.</summary>
        public void Start()
        {
            _services.Register(new EventBus());
            _services.Register(new TimerService());
            _services.Register(new SaveSystem());
        }

        public void Shutdown()
        {
            _services.Clear();
        }
    }
}
