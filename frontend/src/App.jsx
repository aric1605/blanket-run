
import { useState } from 'react'
import './App.css'

import Shelter from './pages/Shelter'
import Collection from './pages/Collection'
import Volunteer from './pages/Volunteer'

function App() {
  const [activePage, setActivePage] = useState('Overview')

  return (
    <div className="app">
      {/* Sidebar */}
      <aside className="sidebar">
        <h2 className="logo">Blanket Run</h2>
        <p className="tagline">Winter Relief Network</p>

        <nav>
          <button onClick={() => setActivePage('Overview')}>
            Overview
          </button>

          <button onClick={() => setActivePage('Shelter')}>
            Shelter Dashboard
          </button>

          <button onClick={() => setActivePage('Collection')}>
            Collection Points
          </button>

          <button onClick={() => setActivePage('Volunteer')}>
            Volunteer Dashboard
          </button>
        </nav>
      </aside>

      {/* Main content */}
      <main className="main-content">
        <header>
          <h2>{activePage}</h2>
          <span>Demo Environment</span>
        </header>

        <section className="content">
          {/* Overview */}
          {activePage === 'Overview' && (
            <div>
              <h1>Make warmth go further.</h1>

              <p>
                A shared platform connecting shelters,
                collection points and volunteers.
              </p>

              <h2>Choose your workspace</h2>

              <div className="cards">
                <div className="card">
                  <h3>Shelter</h3>
                  <p>Create and track supply requests.</p>

                  <button onClick={() => setActivePage('Shelter')}>
                    Open Dashboard
                  </button>
                </div>

                <div className="card">
                  <h3>Collection Point</h3>
                  <p>Manage available supplies.</p>

                  <button onClick={() => setActivePage('Collection')}>
                    Open Dashboard
                  </button>
                </div>

                <div className="card">
                  <h3>Volunteer</h3>
                  <p>Connect available stock with shelter needs.</p>

                  <button onClick={() => setActivePage('Volunteer')}>
                    Open Dashboard
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Shelter Dashboard */}
          {activePage === 'Shelter' && <Shelter />}

          {/* Collection Dashboard */}
          {activePage === 'Collection' && <Collection />}

          {/* Volunteer Dashboard */}
          {activePage === 'Volunteer' && <Volunteer />}
        </section>
      </main>
    </div>
  )
}

export default App
