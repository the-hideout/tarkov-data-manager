let table = false;

$(document).ready( function () {
    //$('.tooltipped').tooltip();
    //$('.modal').modal();
    M.AutoInit();

    const columns = [
        {
            data: 'name',
            render: (data, type, jsonFile) => {
                if (type === 'display') {
                    // file names can come from scanner submissions; never insert them unescaped
                    const name = escapeHtml(data);
                    const dir = encodeURIComponent($('input[name="json-dir"]:checked').val());
                    const downloadUrl = escapeHtml(`/json/${dir}/${encodeURIComponent(data)}`);
                    return `
                        <div><b>${name}</b></div>
                        <div>
                            <a href="${downloadUrl}" class="waves-effect waves-light btn-small filled download-json tooltipped" data-tooltip="Download" data-file="${name}"><i class="material-icons">file_download</i></a>
                            <a href="#" class="waves-effect waves-light btn-small tonal delete-json tooltipped" data-tooltip="Delete" data-file="${name}"><i class="material-icons">delete</i></a>
                        </div>
                    `;
                }
                return data;
            }
        },
        {
            data: 'size',
            render: (data, type, jsonFile) => {
                if (type !== 'display') {
                    return data;
                }
                return Math.round(data / 1000).toLocaleString();
            }
        },
        {
            data: 'modified',
            render: (data, type, jsonFile) => {
                if (type === 'display') {
                    if (!data) return 'N/A';
                    const date = new Date(data);
                    return `${date.toLocaleDateString()} ${date.toLocaleTimeString()}`;
                }
                return data;
            }
        },
    ];
    table = $('table.main').DataTable({
        pageLength: 25,
        order: [[0, 'asc']],
        ajax: {
            url: '/json/'+$('input[name="json-dir"]:checked').val(),
            dataSrc: 'json'
        },
        columns: columns,
        autoWidth: false,
        drawCallback: (settings) => {
            try {
                M.AutoInit();
            } catch (error) {
                console.error('Error initializing materializecss', error);
            }
            $('.delete-json').off('click');
            $('.delete-json').click(function (event) {
                let target = $(event.target);
                if (target[0].nodeName === 'I') target = target.parent();
                target.addClass('disabled');
                const fileName = target.data('file');
                const dir = $('input[name="json-dir"]:checked').val();
                $('#modal-delete-confirm .modal-delete-confirm-file').text(fileName);
                $('#modal-delete-confirm .delete-confirm').data('file', fileName);
                M.Modal.getInstance(document.getElementById('modal-delete-confirm')).open();
            });
        }
    });

    $('input[name="json-dir"]').change(event => {
        table.ajax.url('/json/'+$('input[name="json-dir"]:checked').val());
        table.ajax.reload();
    });

    $('#modal-delete-confirm .delete-confirm').click(event => {
        const dir = $('input[name="json-dir"]:checked').val();
        const fileName = $('#modal-delete-confirm .delete-confirm').data('file');
        $.ajax({
            method: 'DELETE',
            dataType: "json",
            url: `/json/${encodeURIComponent(dir)}/${encodeURIComponent(fileName)}`
        }).done(function (data) {
            new M.Toast({text: data.message});
            if (data.errors.length > 0) {
                for (let i = 0; i < data.errors.length; i++) {
                    new M.Toast({text: data.errors[i]});
                }
                return;
            }
            //target.removeClass('disabled');
            table.ajax.reload();
        });
    });

    $('#modal-delete-confirm .delete-cancel').click(event => {
        const fileName = $('#modal-delete-confirm .delete-confirm').data('file');
        $('.delete-json').each(function(index) {
            const element = $(this);
            if (element.data('file') === fileName) {
                element.removeClass('disabled');
            }
        });
    });

    $('a.json-upload').click(function(event){
        const form = $('form.json-upload').first();
        const formData = new FormData(form[0]);
        if (!formData.has('file') || formData.get('file').size === 0) {
            new M.Toast({text: 'You must select a json file to upload'});
            return;
        }
        fetch('/json/'+$('input[name="json-dir"]:checked').val(), {
            method: 'POST',
            body: formData
        }).then(response => response.json()).then(data => {
            new M.Toast({text: data.message});
            if (data.errors.length > 0) {
                for (let i = 0; i < data.errors.length; i++) {
                    new M.Toast({text: data.errors[i]});
                }
            }
            $('#json-upload').val('');
            table.ajax.reload();
        });
    });
} );