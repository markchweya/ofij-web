# app.py

import os

from flask import Flask, abort, jsonify, render_template

import bis_data

# Initialize the Flask application
app = Flask(__name__)

# Define the route for the home page
@app.route('/')
def index():
    """
    Renders the main index.html template for the home page.
    This function serves as the entry point for the website.
    """
    return render_template('index.html')

# Define the route for the data page
@app.route('/data')
def data():
    """
    Renders the data.html template, which shows real market data.
    This function handles requests for the /data URL.
    """
    return render_template('data.html', datasets=bis_data.list_datasets())

# Define the route for the simulation page
@app.route('/simulation')
def simulation():
    """
    Renders the simulation.html template.
    The agent-based market simulation runs in the visitor's browser.
    """
    return render_template('simulation.html', datasets=bis_data.list_datasets())

# List the real datasets the app can load
@app.route('/api/datasets')
def api_datasets():
    """
    Returns the list of real BIS series that can be loaded.
    """
    return jsonify(bis_data.list_datasets())

# Return one real dataset
@app.route('/api/datasets/<dataset_id>')
def api_dataset(dataset_id):
    """
    Returns one real BIS series as JSON: daily dates and values.
    The data is fetched from the BIS and saved in the instance folder,
    so repeat visits do not ask the BIS again.
    """
    cache_dir = os.path.join(app.instance_path, 'bis-cache')
    try:
        return jsonify(bis_data.get_dataset(dataset_id, cache_dir))
    except KeyError:
        abort(404)
    except bis_data.DataUnavailable:
        return jsonify({'error': 'The BIS data service could not be reached. Please try again later.'}), 502

# Run the Flask application
if __name__ == '__main__':
    # When running the application directly, start the Flask development server.
    # debug=True allows for automatic reloading on code changes and provides a debugger.
    # It should be set to False in a production environment.
    app.run(debug=True)
