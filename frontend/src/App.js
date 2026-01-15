import React from 'react';
import './App.css';
import FileUploader from './components/FileUploader';

function App() {
  return (
    <div className="App">
      <div className="container">
        <header className="header">
          <h1>Large File Upload System</h1>
          <p>Upload ZIP files larger than 1GB with chunked uploads and resume capability</p>
        </header>
        <FileUploader />
      </div>
    </div>
  );
}

export default App;
